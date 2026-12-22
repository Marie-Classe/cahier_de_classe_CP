// api/event.js
// Crée / modifie / supprime un événement dans Google Agenda (depuis l'onglet Listes).
//
// POST /api/event  body JSON :
//   { action: "create", title, description?, date: "2026-12-04", start?: "14:00", end?: "15:00", eventId? }
//     -> si "eventId" est donné, l'événement est mis à jour ; sinon il est créé.
//     -> sans "start" : événement sur la journée entière.
//   { action: "delete", eventId }
// Réponse : { ok: true, eventId, link }
//
// Configuration nécessaire sur Vercel :
//   GOOGLE_CALENDAR_ID = l'adresse de ton agenda (Google Agenda > Paramètres de l'agenda >
//                        "Intégrer l'agenda" > ID de l'agenda, souvent ton adresse Gmail)
//   + dans Google Agenda > Paramètres de l'agenda > "Partager avec des personnes en particulier",
//     ajouter l'e-mail du compte de service (client_email du fichier .json) avec la permission
//     « Apporter des modifications aux événements »
//   + activer « Google Calendar API » dans la console Google Cloud du compte de service.

const { google } = require('googleapis');

function getCalendarClient(){
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON n'est pas configuré sur Vercel.");
  let creds;
  try{ creds = JSON.parse(raw); }catch(e){ throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON invalide.'); }
  const auth = new google.auth.JWT({
    email: creds.client_email,
    key: creds.private_key,
    scopes: ['https://www.googleapis.com/auth/calendar.events']
  });
  return google.calendar({ version: 'v3', auth });
}

function addOneDay(dateStr){
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS'){ res.status(200).end(); return; }
  if (req.method !== 'POST'){ res.status(405).json({ error: 'POST uniquement.' }); return; }

  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId){
    res.status(500).json({ error: "GOOGLE_CALENDAR_ID n'est pas configuré sur Vercel (voir les instructions en tête de api/event.js)." });
    return;
  }

  try{
    const cal = getCalendarClient();
    const { action, title, description, date, start, end, eventId } = req.body || {};

    if (action === 'delete'){
      if (!eventId){ res.status(400).json({ error: 'eventId manquant.' }); return; }
      try{ await cal.events.delete({ calendarId, eventId }); }
      catch(e){ if (!(e && (e.code === 404 || e.code === 410))) throw e; }
      res.status(200).json({ ok: true });
      return;
    }

    if (!title || !date){ res.status(400).json({ error: 'Titre et date obligatoires.' }); return; }
    const tz = 'Europe/Paris';
    const body = { summary: title, description: description || '' };
    if (start){
      const endTime = end || (() => { const [h, m] = start.split(':').map(Number); return String((h + 1) % 24).padStart(2, '0') + ':' + String(m).padStart(2, '0'); })();
      body.start = { dateTime: `${date}T${start}:00`, timeZone: tz };
      body.end = { dateTime: `${date}T${endTime}:00`, timeZone: tz };
    } else {
      body.start = { date };
      body.end = { date: addOneDay(date) };
    }

    let result;
    if (eventId){
      try{
        result = await cal.events.update({ calendarId, eventId, requestBody: body });
      }catch(e){
        if (e && (e.code === 404 || e.code === 410)) result = await cal.events.insert({ calendarId, requestBody: body });
        else throw e;
      }
    } else {
      result = await cal.events.insert({ calendarId, requestBody: body });
    }
    res.status(200).json({ ok: true, eventId: result.data.id, link: result.data.htmlLink });
  }catch(e){
    const msg = (e && e.message) || String(e);
    res.status(500).json({ error: msg });
  }
};
