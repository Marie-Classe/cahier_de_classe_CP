// api/gpt.js
// Renvoie le contenu de l'onglet « GPT » (cherché dans le classeur de progression, puis dans le classeur de données).
// GET /api/gpt -> { tab, rows: [[...], ...] }
const { getSheetsClient } = require('./lib/google');
const norm = s => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const wanted = norm((req.query && req.query.tab) || 'gpt');   // ?tab=Listbrut pour lire un autre onglet (ex. liste des élèves)
  res.setHeader('Cache-Control', 'no-store');
  const ids = [process.env.PROGRESSION_SHEET_ID, process.env.SHEET_ID].filter((x, i, a) => x && a.indexOf(x) === i);
  if (!ids.length){ res.status(500).json({ error: "Aucun classeur configuré (PROGRESSION_SHEET_ID / SHEET_ID)." }); return; }
  try{
    const sheets = getSheetsClient();
    const seen = [];
    for (const id of ids){
      const meta = await sheets.spreadsheets.get({ spreadsheetId: id, fields: 'sheets.properties.title' });
      const titles = (meta.data.sheets || []).map(s => s.properties.title);
      seen.push(...titles);
      const tab = titles.find(t => norm(t) === wanted) || titles.find(t => norm(t).startsWith(wanted));
      if (!tab) continue;
      const r = await sheets.spreadsheets.values.get({ spreadsheetId: id, range: `'${tab}'!A1:AZ200`, valueRenderOption: 'FORMATTED_VALUE' });
      res.status(200).json({ tab, rows: r.data.values || [] });
      return;
    }
    res.status(404).json({ error: "Onglet introuvable.", tabs: seen });
  }catch(e){
    res.status(500).json({ error: String(e && e.message || e) });
  }
};
