// Reads the files one finished fold left in its folder (folds/<n>/), as the
// jobs run as the user and could have left anything there: only ordinary files
// inside the workspace, never larger than a cap, parsed as text or JSON. Gives
// the numbers the results table shows.
const path = require('path');
const workspaceFiles = require('./workspaceFiles');
const { scoreFold, chainsOfCif } = require('./screenScores');

const MAX_SUMMARY_BYTES = 256 * 1024;
const MAX_CIF_BYTES = 40 * 1024 * 1024;
const MAX_CSV_BYTES = 256 * 1024;
const MAX_DEPTH = 3;

// The shallowest file in `dir` (searched down MAX_DEPTH levels) whose name ends
// with `suffix`, or null.
async function findFile(root, dir, suffix, depth = 0) {
  let names;
  try {
    names = (await workspaceFiles.readdir(root, dir)).sort();
  } catch (err) {
    return null;
  }
  const folders = [];
  for (const name of names) {
    if (name.endsWith(suffix)) {
      try {
        const info = await workspaceFiles.stat(root, path.join(dir, name));
        if (info.isFile()) return path.join(dir, name);
      } catch (err) {
        // not readable: not it
      }
    } else if (depth < MAX_DEPTH && !name.startsWith('.')) {
      folders.push(name);
    }
  }
  for (const name of folders) {
    const info = await workspaceFiles.stat(root, path.join(dir, name)).catch(() => null);
    if (!info || !info.isDirectory()) continue;
    const found = await findFile(root, path.join(dir, name), suffix, depth + 1);
    if (found) return found;
  }
  return null;
}

// A comma-separated file with a header line -> [{ header: value }]; numbers
// become numbers, empty and 'nan' become null. Quoted fields without line
// breaks are supported.
function parseCsv(text) {
  const rows = String(text || '').split('\n').map(l => l.replace(/\r$/, '')).filter(l => l.trim() !== '');
  if (rows.length < 2) return [];
  const split = line => {
    const out = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { current += '"'; i += 1; } else if (ch === '"') quoted = false; else current += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { out.push(current); current = ''; } else current += ch;
    }
    out.push(current);
    return out;
  };
  const headers = split(rows[0]).map(h => h.trim());
  return rows.slice(1).map(line => {
    const cells = split(line);
    const row = {};
    headers.forEach((h, i) => {
      const raw = (cells[i] || '').trim();
      if (raw === '' || /^nan$/i.test(raw) || /^none$/i.test(raw)) row[h] = null;
      else row[h] = Number.isFinite(Number(raw)) ? Number(raw) : raw;
    });
    return row;
  });
}

// AlphaFold-Multimer's ranking_debug.json ({ "iptm+ptm": { model: score }, order }) ->
// the best model's ranking score (0.8 ipTM + 0.2 pTM); null when it has none.
function multimerRanking(text) {
  try {
    const scores = Object.values((JSON.parse(text) || {})['iptm+ptm'] || {}).filter(v => typeof v === 'number' && Number.isFinite(v));
    return scores.length ? Math.max(...scores) : null;
  } catch (err) {
    return null;
  }
}

// Fold's files -> { scores, judge, model } where scores is scoreFold's answer
// (or null when the fold has no summary file) and judge is the first row of
// AlphaJudge's CSV as read (all its columns), or null.
async function readFoldResult(root, foldDir, foldChains) {
  const summaryFile = await findFile(root, foldDir, '_summary_confidences.json');
  let summary = null;
  if (summaryFile) {
    try {
      summary = JSON.parse(await workspaceFiles.readFile(root, summaryFile, 'utf8', { maxBytes: MAX_SUMMARY_BYTES }));
    } catch (err) {
      summary = null;
    }
  }
  const modelFile = await findFile(root, foldDir, '_model.cif');
  let observed = [];
  if (modelFile) {
    try {
      observed = chainsOfCif(await workspaceFiles.readFile(root, modelFile, 'utf8', { maxBytes: MAX_CIF_BYTES }));
    } catch (err) {
      observed = [];
    }
  }
  let judge = null;
  try {
    const rows = parseCsv(await workspaceFiles.readFile(root, path.join(foldDir, 'scores_summary.csv'), 'utf8', { maxBytes: MAX_CSV_BYTES }));
    judge = rows[0] || null;
  } catch (err) {
    judge = null;
  }
  if (!summary) {
    // AlphaFold-Multimer: no summary file; the ranking and AlphaJudge's row are what there is
    const rankingFile = await findFile(root, foldDir, 'ranking_debug.json');
    if (rankingFile) {
      let ranking = null;
      try {
        ranking = multimerRanking(await workspaceFiles.readFile(root, rankingFile, 'utf8', { maxBytes: MAX_SUMMARY_BYTES }));
      } catch (err) {
        ranking = null;
      }
      const pdb = await findFile(root, foldDir, 'ranked_0.pdb');
      const own = judge && typeof judge.iptm === 'number' ? judge.iptm : null;
      return {
        scores: { ...scoreFold({ summary: { ranking_score: ranking, iptm: own }, observed: [], foldChains }), predictor: 'multimer' },
        judge,
        model: pdb ? path.relative(foldDir, pdb) : null
      };
    }
  }
  return {
    scores: summary ? scoreFold({ summary, observed, foldChains }) : null,
    judge,
    model: modelFile ? path.relative(foldDir, modelFile) : null
  };
}

module.exports = { parseCsv, findFile, readFoldResult, multimerRanking };
