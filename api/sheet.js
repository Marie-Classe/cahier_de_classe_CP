// api/sheet.js
// Lecture et écriture génériques sur un onglet du Google Sheet de données.
//
// GET  /api/sheet?tab=Observations
//      -> { rows: [ [colA, colB, ...], ... ] }  (toutes les lignes, en-tête comprise)
//
// POST /api/sheet   body JSON: { tab: "Observations", row: [...] }
//      -> ajoute une ligne à la fin de l'onglet (journal, pas de mise à jour)
//
// POST /api/sheet   body JSON: { tab: "Évaluation", row: [...], matchColumns: [0,3,4] }
//      -> cherche une ligne existante dont les colonnes indiquées (index 0 = colonne A)
//         correspondent déjà à "row" ; si trouvée, la remplace ; sinon, l'ajoute.

const { getSheetsClient } = require('./lib/google');

function sheetIdPreview(id){
  if (!id) return '(vide)';
  if (id.length <= 10) return `"${id}" (${id.length} caractères)`;
  return `"${id.slice(0,6)}...${id.slice(-4)}" (${id.length} caractères)`;
}

// Seul l'onglet "Cahier-journal" a besoin de formules (=LIEN_HYPERTEXTE sur les titres).
// Partout ailleurs, on force l'écriture en texte brut (RAW) pour empêcher Google Sheets
// de "deviner" et convertir nos dates ("2026-09-15") en vraies cellules Date, ce qui
// provoquait des doublons (la même date relue sous deux formats différents).
function inputOptionFor(tab){
  return tab === 'Cahier-journal' ? 'USER_ENTERED' : 'RAW';
}


// Une cellule "=LIEN_HYPERTEXTE(\"url\";\"titre\")" est relue par Google comme "titre" : on compare donc
// uniquement le texte affiché, sinon chaque envoi du Cahier journal créerait un doublon.
function normalizeCell(v){
  const str = String(v == null ? '' : v);
  const m = str.match(/^=(?:LIEN_HYPERTEXTE|HYPERLINK)\(\s*"(?:[^"]|"")*"\s*[;,]\s*"((?:[^"]|"")*)"\s*\)$/i);
  return m ? m[1].replace(/""/g, '"') : str;
}

// Onglets créés automatiquement (avec leur ligne d'en-tête) s'ils n'existent pas encore
const AUTO_TABS = {
  'Appréciations': ['ID', 'Date', 'Élève', 'Appréciation', 'Statut', 'Période'],
  'Notes et listes': ['ID', 'Type', 'Titre', 'Contenu', 'Catégorie', 'Couleur', 'Statut', 'Échéance', 'Événement', 'Modifié le'],
  'Classe': ['ID', 'Type', 'Nom', 'Données', 'Modifié le'],
  'Notes journal': ['ID', 'Date', 'Tâche', 'Note', 'Modifié le'],
  'Temps': ['ID', 'Date', 'Début', 'Étiquette', 'Minutes', 'Note', 'Semaine', 'Statut', 'Modifié le', 'Indication'],
  'Plans de classe': ['ID', 'Date', 'Période', 'Nom', 'Données'],
  'Synthèse élève': ['Élève', 'Mis à jour', 'Infos et santé', 'Besoin d\'aide', 'Obstacles', 'Appuis', 'Actions à mettre en place', 'Observations', 'Validations', 'Comportement', 'Appréciations déjà écrites', 'Pistes de travail'],
  'Livret scolaire': ['Période', 'Élève', 'Genre', 'Domaine', 'Sous-domaine', 'Éléments travaillés', 'Niveau', 'Commentaire', 'Acquis', 'En cours', 'Envoyé le']
};
async function ensureTab(sheets, spreadsheetId, tab){
  if (!tab || !AUTO_TABS[tab]) return;
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties.title' });
  if ((meta.data.sheets || []).some(s => s.properties.title === tab)) return;
  await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ addSheet: { properties: { title: tab } } }] } });
  await sheets.spreadsheets.values.update({ spreadsheetId, range: `${tab}!A1:${String.fromCharCode(64 + AUTO_TABS[tab].length)}1`, valueInputOption: 'RAW', requestBody: { values: [AUTO_TABS[tab]] } });
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS'){ res.status(200).end(); return; }

  const sheetId = process.env.SHEET_ID;
  if (!sheetId){
    res.status(500).json({ error: "SHEET_ID n'est pas configuré sur Vercel." });
    return;
  }

  try{
    const sheets = getSheetsClient();
    await ensureTab(sheets, sheetId, req.method === 'GET' ? req.query.tab : (req.body || {}).tab);

    if (req.method === 'GET'){
      const tab = req.query.tab;
      if (!tab){ res.status(400).json({ error: "Paramètre 'tab' manquant." }); return; }
      const result = await sheets.spreadsheets.values.get({
        spreadsheetId: sheetId,
        range: `${tab}!A:Z`
      });
      res.status(200).json({ rows: result.data.values || [] });
      return;
    }

    if (req.method === 'POST'){
      const { tab, row, rows, matchColumns } = req.body || {};
      const inputOption = inputOptionFor(tab);

      // Mode "upserts" : plusieurs lignes à créer OU mettre à jour d'un coup, avec UNE seule lecture
      // et au plus deux écritures (évite les erreurs de quota / de délai quand on valide toute la classe).
      if (tab && Array.isArray(req.body.upserts)){
        const items = req.body.upserts.filter(u => u && Array.isArray(u.row));
        if (items.length === 0){ res.status(200).json({ ok: true, updated: 0, appended: 0 }); return; }
        const existing = await sheets.spreadsheets.values.get({ spreadsheetId: sheetId, range: `${tab}!A:Z` });
        const values = (existing.data.values || []).map(r => r.slice());
        const baseLen = values.length;
        const updates = [];   // { range, values }
        const appends = [];
        items.forEach(u => {
          const mc = Array.isArray(u.matchColumns) ? u.matchColumns : [];
          let idx = -1;
          if (mc.length > 0){
            for (let i = 1; i < values.length; i++){
              const r = values[i];
              if (mc.every(ci => normalizeCell(r[ci]) === normalizeCell(u.row[ci]))){ idx = i; break; }
            }
          }
          if (idx >= baseLen){            // la ligne correspond à une ligne créée plus tôt dans ce même lot
            values[idx] = u.row.slice();
            appends[idx - baseLen] = u.row;
          } else if (idx >= 0){
            values[idx] = u.row.slice();
            const n = idx + 1;
            const already = updates.findIndex(x => x.range === `${tab}!A${n}:Z${n}`);
            if (already >= 0) updates[already].values = [u.row]; else updates.push({ range: `${tab}!A${n}:Z${n}`, values: [u.row] });
          } else {
            values.push(u.row.slice());
            appends.push(u.row);
          }
        });
        if (updates.length){
          await sheets.spreadsheets.values.batchUpdate({
            spreadsheetId: sheetId,
            requestBody: { valueInputOption: inputOption, data: updates }
          });
        }
        if (appends.length){
          await sheets.spreadsheets.values.append({
            spreadsheetId: sheetId,
            range: `${tab}!A:Z`,
            valueInputOption: inputOption,
            insertDataOption: 'INSERT_ROWS',
            requestBody: { values: appends }
          });
        }
        res.status(200).json({ ok: true, updated: updates.length, appended: appends.length });
        return;
      }

      // Mode lot : plusieurs lignes à ajouter d'un coup, sans lecture préalable
      // (utilisé quand on sait déjà côté app qu'elles sont absentes — évite de multiplier
      // les requêtes de lecture/écriture et de dépasser le quota Google Sheets).
      if (tab && Array.isArray(rows)){
        if (rows.length === 0){ res.status(200).json({ ok: true, appended: 0 }); return; }
        await sheets.spreadsheets.values.append({
          spreadsheetId: sheetId,
          range: `${tab}!A:Z`,
          valueInputOption: inputOption,
          insertDataOption: 'INSERT_ROWS',
          requestBody: { values: rows }
        });
        res.status(200).json({ ok: true, appended: rows.length });
        return;
      }

      if (!tab || !Array.isArray(row)){
        res.status(400).json({ error: "Corps attendu : { tab: string, row: string[] }" });
        return;
      }

      if (Array.isArray(matchColumns) && matchColumns.length > 0){
        const existing = await sheets.spreadsheets.values.get({
          spreadsheetId: sheetId,
          range: `${tab}!A:Z`
        });
        const values = existing.data.values || [];
        let matchIndex = -1; // index dans "values" (0 = en-tête)
        for (let i = 1; i < values.length; i++){
          const r = values[i];
          const isMatch = matchColumns.every(ci => normalizeCell(r[ci]) === normalizeCell(row[ci]));
          if (isMatch){ matchIndex = i; break; }
        }
        if (matchIndex >= 0){
          const sheetRowNumber = matchIndex + 1; // values[i] correspond à la ligne (i+1) de la feuille
          await sheets.spreadsheets.values.update({
            spreadsheetId: sheetId,
            range: `${tab}!A${sheetRowNumber}:Z${sheetRowNumber}`,
            valueInputOption: inputOption,
            requestBody: { values: [row] }
          });
          res.status(200).json({ ok: true, updated: true });
          return;
        }
      }

      await sheets.spreadsheets.values.append({
        spreadsheetId: sheetId,
        range: `${tab}!A:Z`,
        valueInputOption: inputOption,
        insertDataOption: 'INSERT_ROWS',
        requestBody: { values: [row] }
      });
      res.status(200).json({ ok: true, appended: true });
      return;
    }

    res.status(405).json({ error: 'Méthode non supportée.' });
  }catch(e){
    res.status(500).json({ error: 'Erreur Google Sheets : ' + e.message + ' — SHEET_ID utilisé : ' + sheetIdPreview(sheetId) });
  }
};
