// api/groupes.js
// Lit l'onglet « Groupe » (ou « Groupes ») du Google Sheet :
//   - colonne « Lundi » : les prénoms sont sous l'intitulé ; la classe est dans la 2ᵉ colonne suivante
//   - colonne « Mardi » : idem
// GET /api/groupes  ->  { tab, lundi: [{prenom, classe}], mardi: [{prenom, classe}] }

const { getSheetsClient } = require('./lib/google');

const norm = s => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS'){ res.status(200).end(); return; }

  const ids = [process.env.PROGRESSION_SHEET_ID, process.env.SHEET_ID].filter((x, i, a) => x && a.indexOf(x) === i);
  if (!ids.length){ res.status(500).json({ error: "Aucun classeur configuré (PROGRESSION_SHEET_ID / SHEET_ID)." }); return; }

  try{
    const sheets = getSheetsClient();
    let sheetId = null, tab = null; const names = [];
    for (const id of ids){
      const meta = await sheets.spreadsheets.get({ spreadsheetId: id, fields: 'sheets.properties.title' });
      const nn = (meta.data.sheets || []).map(s => s.properties.title); names.push(...nn);
      const t = nn.find(n => norm(n) === 'groupe') || nn.find(n => norm(n) === 'groupes') || nn.find(n => norm(n).startsWith('groupe'));
      if (t){ sheetId = id; tab = t; break; }
    }
    if (!tab){ res.status(404).json({ error: "Onglet « Groupe » introuvable.", tabs: names }); return; }

    const result = await sheets.spreadsheets.values.get({
      spreadsheetId: sheetId, range: `'${tab}'!A1:Z300`, valueRenderOption: 'FORMATTED_VALUE'
    });
    const rows = result.data.values || [];

    const readColumn = dayName => {
      // 1) repérer la cellule d'intitulé « Lundi » / « Mardi »
      let hr = -1, hc = -1;
      for (let r = 0; r < Math.min(rows.length, 30) && hr < 0; r++){
        const row = rows[r] || [];
        for (let c = 0; c < row.length; c++){
          if (norm(row[c]) === dayName || norm(row[c]).startsWith(dayName + ' ')){ hr = r; hc = c; break; }
        }
      }
      if (hr < 0) return [];
      // 2) prénoms sous l'intitulé, classe 2 colonnes plus loin ; on s'arrête après 2 lignes vides de suite
      const out = [];
      let blanks = 0;
      for (let r = hr + 1; r < rows.length; r++){
        const row = rows[r] || [];
        const prenom = String(row[hc] == null ? '' : row[hc]).trim();
        if (!prenom){ if (++blanks >= 2) break; continue; }
        blanks = 0;
        if (['prenom','prenoms','eleve','eleves','nom'].includes(norm(prenom))) continue; // ligne de sous-titres éventuelle
        out.push({ prenom, classe: String(row[hc + 2] == null ? '' : row[hc + 2]).trim() });
      }
      return out;
    };

    res.status(200).json({ tab, lundi: readColumn('lundi'), mardi: readColumn('mardi') });
  }catch(err){
    console.error(err);
    res.status(500).json({ error: String(err && err.message || err) });
  }
};
