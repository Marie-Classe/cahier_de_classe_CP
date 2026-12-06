// api/events.js
// Fonction serverless Vercel : lit l'agenda Google (même adresse secrète iCal que agenda.js) et renvoie
// tous les événements entre deux dates, pour afficher le calendrier de l'année dans l'app.
//
// Appel : GET /api/events?from=2026-08-01&to=2027-07-31
// Réponse : { events: [ { date: "2026-10-08", title, allDay: true|false, start: "10h05", end: "10h30" } ] }
//
// Configuration : ICS_URL (déjà configurée pour agenda.js).

const ical = require('node-ical');

function parisParts(date){
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(date);
  const g = t => parts.find(p => p.type === t).value;
  return { dateStr: `${g('year')}-${g('month')}-${g('day')}`, hour: parseInt(g('hour'), 10) % 24, minute: parseInt(g('minute'), 10) };
}
const pad = n => String(n).padStart(2, '0');
const hm = p => `${p.hour}h${pad(p.minute)}`;
const addDaysStr = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

let CACHE = { at: 0, data: null };

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const { from, to } = req.query;
  const icsUrl = process.env.ICS_URL;
  if (!icsUrl){ res.status(500).json({ error: "ICS_URL n'est pas configurée sur Vercel." }); return; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '')){ res.status(400).json({ error: "Paramètres 'from' et 'to' attendus (YYYY-MM-DD)." }); return; }
  if (Date.parse(to) - Date.parse(from) > 400 * 86400000){ res.status(400).json({ error: 'Plage trop longue (400 jours max).' }); return; }
  try{
    if (!CACHE.data || Date.now() - CACHE.at > 5 * 60 * 1000){ CACHE = { at: Date.now(), data: await ical.async.fromURL(icsUrl) }; }
    const data = CACHE.data, events = [];
    const inRange = d => d >= from && d <= to;
    const push = (it, startD, endD) => {
      if (String(it.status || '').toUpperCase() === 'CANCELLED') return;
      const allDay = it.datetype === 'date' || (it.start && it.start.dateOnly);
      if (allDay){
        let d = startD.toISOString().slice(0, 10);
        let last = endD ? addDaysStr(endD.toISOString().slice(0, 10), -1) : d; if (last < d) last = d;
        for (let i = 0; i < 40 && d <= last; i++){ if (inRange(d)) events.push({ date: d, title: it.summary || '', allDay: true, start: '', end: '' }); d = addDaysStr(d, 1); }
      } else {
        const st = parisParts(startD), en = parisParts(endD || startD);
        if (inRange(st.dateStr)) events.push({ date: st.dateStr, title: it.summary || '', allDay: false, start: hm(st), end: hm(en) });
      }
    };
    const sameInstant = (x, y) => Math.abs(new Date(x).getTime() - new Date(y).getTime()) < 1000;
    const overrides = [];
    Object.values(data).forEach(item => { if (item.type === 'VEVENT'){ if (item.recurrenceid && item.start) overrides.push(item); Object.values(item.recurrences || {}).forEach(o => { if (o && o.start) overrides.push(o); }); } });
    Object.values(data).forEach(item => {
      if (item.type !== 'VEVENT' || !item.start || item.recurrenceid) return;
      const dur = new Date(item.end || item.start) - new Date(item.start);
      if (item.rrule){
        let occ = [];
        try{ occ = item.rrule.between(new Date(Date.parse(from) - 2 * 86400000), new Date(Date.parse(to) + 3 * 86400000), true); }catch(e){}
        const ex = Object.values(item.exdate || {});
        occ.forEach(d => {
          if (ex.some(x => sameInstant(x, d))) return;
          if (overrides.some(o => sameInstant(o.recurrenceid || o.start, d) && (!o.uid || !item.uid || o.uid === item.uid))) return;
          push(item, d, new Date(d.getTime() + dur));
        });
      } else push(item, new Date(item.start), new Date(item.end || item.start));
    });
    overrides.forEach(o => push(o, new Date(o.start), new Date(o.end || o.start)));
    events.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    res.status(200).json({ events: events.slice(0, 4000) });
  }catch(e){ res.status(500).json({ error: "Erreur de lecture de l'agenda : " + e.message }); }
};
