// api/agenda.js
// Fonction serverless Vercel : lit l'agenda Google (adresse secrète iCal) et renvoie,
// pour une date donnée, la liste des événements de ce jour-là avec leurs horaires.
//
// Appel : GET /api/agenda?date=2026-09-10
// Réponse : { events: [ { title, description, start: "10h05", end: "10h30", startMinutes, endMinutes } ] }
//
// Configuration nécessaire sur Vercel (Project Settings > Environment Variables) :
//   ICS_URL = l'adresse secrète iCal de ton agenda Google
//   (Google Agenda > Paramètres > ton agenda > "Intégrer l'agenda" > "Adresse secrète au format iCal")

const ical = require('node-ical');

// Convertit une Date JS en heure/minute et en date (YYYY-MM-DD) exprimées dans le
// fuseau Europe/Paris, quel que soit le fuseau du serveur (Vercel tourne en UTC).
function toParisParts(date){
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(date);
  const get = t => parts.find(p => p.type === t).value;
  return {
    dateStr: `${get('year')}-${get('month')}-${get('day')}`,
    hour: parseInt(get('hour'), 10) % 24, // Intl peut renvoyer "24" pour minuit
    minute: parseInt(get('minute'), 10)
  };
}

module.exports = async (req, res) => {
  // Autorise l'app (n'importe quelle origine) à appeler cette fonction
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store, max-age=0'); // toujours la version la plus récente de l'agenda

  const { date } = req.query; // format attendu : YYYY-MM-DD
  const icsUrl = process.env.ICS_URL;

  if (!icsUrl) {
    res.status(500).json({ error: "La variable d'environnement ICS_URL n'est pas configurée sur Vercel." });
    return;
  }
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: "Paramètre 'date' manquant ou invalide (attendu: YYYY-MM-DD)." });
    return;
  }

  try {
    const data = await ical.async.fromURL(icsUrl);
    const pad = n => String(n).padStart(2, '0');
    const events = [];

    const push = (it, startD, endD) => {
      if (String(it.status || '').toUpperCase() === 'CANCELLED') return;
      const st = toParisParts(startD), en = toParisParts(endD || startD);
      events.push({
        title: it.summary || '',
        description: it.description || '',
        start: `${st.hour}h${pad(st.minute)}`,
        end: `${en.hour}h${pad(en.minute)}`,
        startMinutes: st.hour * 60 + st.minute,
        endMinutes: en.hour * 60 + en.minute
      });
    };
    const sameInstant = (x, y) => Math.abs(new Date(x).getTime() - new Date(y).getTime()) < 1000;

    // Occurrences modifiées (déplacées / renommées) : selon la version de la librairie, elles sont
    // rattachées à la série (item.recurrences) ou listées à part avec un RECURRENCE-ID. On les réunit.
    const allOverrides = new Map();
    Object.values(data).forEach(item => {
      if (item.type !== 'VEVENT') return;
      if (item.recurrenceid && item.start) allOverrides.set((item.uid || '') + '|' + new Date(item.recurrenceid).getTime() + '|' + new Date(item.start).getTime(), item);
      Object.values(item.recurrences || {}).forEach(o => { if (o && o.start) allOverrides.set((o.uid || item.uid || '') + '|' + new Date(o.recurrenceid || o.start).getTime() + '|' + new Date(o.start).getTime(), Object.assign({ uid: item.uid }, o)); });
    });
    const overrideList = Array.from(allOverrides.values());

    Object.values(data).forEach(item => {
      if (item.type !== 'VEVENT' || !item.start) return;
      if (item.recurrenceid) return; // traité via overrideList
      const dur = (new Date(item.end || item.start)) - (new Date(item.start));

      if (item.rrule){
        let occ = [];
        try{
          const windowStart = new Date(date + 'T00:00:00Z'); windowStart.setUTCDate(windowStart.getUTCDate() - 1);
          const windowEnd = new Date(date + 'T23:59:59Z'); windowEnd.setUTCDate(windowEnd.getUTCDate() + 1);
          occ = item.rrule.between(windowStart, windowEnd, true);
        }catch(e){ /* règle non gérée */ }
        const exdates = Object.values(item.exdate || {});
        const overrides = overrideList.filter(o => !o.uid || !item.uid || o.uid === item.uid);
        occ.forEach(d => {
          if (exdates.some(x => sameInstant(x, d))) return;                 // occurrence supprimée
          const ov = overrides.find(o => sameInstant(o.recurrenceid || o.start, d));
          if (ov) return;                                                   // occurrence modifiée : traitée ci-dessous
          // heure d'origine de la série, appliquée au jour de l'occurrence
          const o = toParisParts(new Date(item.start));
          const day = toParisParts(d).dateStr;
          if (day !== date) return;
          const startD = new Date(item.start), endD = new Date(item.end || item.start);
          // on garde l'heure d'origine (Paris) : décalage = jour d'occurrence - jour d'origine
          const dayShift = Math.round((Date.parse(day + 'T00:00:00Z') - Date.parse(o.dateStr + 'T00:00:00Z')) / 86400000);
          const s2 = new Date(startD.getTime() + dayShift * 86400000);
          push(item, s2, new Date(s2.getTime() + dur));
        });
      } else {
        if (toParisParts(new Date(item.start)).dateStr === date) push(item, new Date(item.start), new Date(item.end || item.start));
      }
    });

    overrideList.forEach(o => { if (toParisParts(new Date(o.start)).dateStr === date) push(o, new Date(o.start), new Date(o.end || o.start)); });

    events.sort((a, b) => a.startMinutes - b.startMinutes);
    res.status(200).json({ events });
  } catch (e) {
    res.status(500).json({ error: "Erreur de lecture de l'agenda : " + e.message });
  }
};
