// api/appreciation.js
// Génère une appréciation générale pour le livret d'un élève de CP, à partir des évaluations,
// des observations, des missions et de la précédente appréciation (API Claude).
//
// Variables d'environnement Vercel : ANTHROPIC_API_KEY (obligatoire), ANTHROPIC_MODEL (optionnelle)
// POST /api/appreciation
//   body JSON : { eleve, date, evaluations:[{domaine, niveau, acquis:[], enCours:[]}], observations:[{date, texte}], missions:[...], precedente }
//   -> { appreciation: "..." }

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';

const SYSTEM_PROMPT = `Tu aides une enseignante de CP (école primaire française) à rédiger l'appréciation générale du livret scolaire d'un élève.

Règles impératives :
- Ton bienveillant et encourageant, professionnel, adapté à des parents. Valorise d'abord les réussites et les progrès, puis formule les difficultés comme des axes de progrès concrets (« poursuivre l'entraînement à… »). Jamais de jugement sur la personne.
- Appuie-toi uniquement sur les données fournies (évaluations, observations, missions, précédente appréciation). N'invente aucun fait. Les évaluations se mettent en place progressivement : un niveau « partiellement atteint » en début d'année est une étape normale.
- Si une précédente appréciation est fournie, tiens-en compte : évite de la répéter mot pour mot, montre l'évolution depuis (progrès, point qui s'améliore, nouvel objectif).
- Respecte le genre indiqué de l'élève (fille ou garçon) pour les pronoms et les accords ; s'il n'est pas indiqué, n'emploie ni « il » ni « elle » et utilise le prénom ou des tournures neutres.
- 4 à 6 phrases, en un seul paragraphe, en français, texte simple (pas de Markdown, pas de liste, pas de titre).
- Termine par un encouragement ou un objectif pour la suite.

Réponds UNIQUEMENT avec l'appréciation, sans texte autour.`;

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS'){ res.status(200).end(); return; }
  if (req.method !== 'POST'){ res.status(405).json({ error: 'Méthode non supportée.' }); return; }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey){ res.status(500).json({ error: "ANTHROPIC_API_KEY n'est pas configurée sur Vercel." }); return; }

  const { eleve, genre, date, evaluations, observations, missions, precedente } = req.body || {};
  if (!eleve){ res.status(400).json({ error: 'Élève manquant.' }); return; }

  const lines = [];
  lines.push(`Élève : ${eleve}` + (genre ? ` (${genre})` : ''));
  lines.push(`Date : ${date || '(non précisée)'}`);
  lines.push('\nÉvaluations (niveau proposé au regard de la classe, d\'après les évaluations commencées en début d\'année) :');
  (evaluations || []).forEach(e => lines.push(`- ${e.domaine} : ${e.niveau}` + (e.acquis && e.acquis.length ? ` | acquis : ${e.acquis.join(', ')}` : '') + (e.enCours && e.enCours.length ? ` | en cours : ${e.enCours.join(', ')}` : '')));
  if (!(evaluations || []).length) lines.push('(aucune évaluation exploitable)');
  lines.push('\nObservations de l\'enseignante :');
  (observations || []).slice(0, 40).forEach(o => lines.push(`- ${o.date || ''} : ${String(o.texte || '').slice(0, 400)}`));
  if (!(observations || []).length) lines.push('(aucune observation)');
  if ((missions || []).length){
    lines.push('\nMissions (savoir-être, méthodologie, compétences transversales ; « acquises » = validées 3 fois à chaque palier) :');
    missions.forEach(m => {
      if (typeof m === 'string'){ lines.push('- ' + m); return; }
      lines.push(`- ${m.categorie} : ` + (m.acquises && m.acquises.length ? 'acquises → ' + m.acquises.join(' ; ') : '') + (m.enCours && m.enCours.length ? ((m.acquises && m.acquises.length) ? ' | ' : '') + 'en cours → ' + m.enCours.join(' ; ') : ''));
    });
  }
  lines.push('\nPrécédente appréciation : ' + (precedente ? String(precedente).slice(0, 1500) : '(aucune)'));

  try{
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: 900, system: SYSTEM_PROMPT, messages: [{ role: 'user', content: lines.join('\n') }] })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok){ res.status(502).json({ error: 'Erreur API Claude : ' + ((data && data.error && data.error.message) || resp.status) }); return; }
    const out = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
    res.status(200).json({ appreciation: out });
  }catch(e){
    res.status(500).json({ error: 'Erreur : ' + e.message });
  }
};
