// Which finished folds of a screen are "the best": ranked by the screen's own
// main score, the interface ipTM (the best of the interface ipTMs the fold
// has), kept when it is at least MIN_INTERFACE_IPTM, and no more than TOP of
// them. Controls and folds without that score are never picked. Pure functions.
const MIN_INTERFACE_IPTM = 0.6;
const TOP = 10;
// what the best of a screen are modelled with: AlphaFold 3 only
const BEST_OPTIONS = { engines: ['alphafold3'], seeds: 1, templates: true };

const finite = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Every finished fold that has the score, best first, with its place (rank 1 =
// best; equal scores share the order of their fold number). folds: [{ ord,
// candidate, control, state, scores }].
function rankByInterface(folds) {
  const rows = folds
    .filter(f => f.state === 'done' && !f.control && f.scores && finite(f.scores.interfaceIptmBest) !== null)
    .map(f => ({ ord: f.ord, candidate: f.candidate || null, pattern: f.pattern || '', score: f.scores.interfaceIptmBest }));
  rows.sort((a, b) => b.score - a.score || a.ord - b.ord);
  return rows.map((r, i) => ({ ...r, rank: i + 1 }));
}

// The folds to send: the ranked ones at or above the least score, the first
// `top` of them. Fewer when fewer pass, none when none do.
function pickBest(folds, { min = MIN_INTERFACE_IPTM, top = TOP } = {}) {
  return rankByInterface(folds).filter(r => r.score >= min).slice(0, top);
}

// One line for the page: what the rule was.
function ruleText({ min = MIN_INTERFACE_IPTM, top = TOP } = {}) {
  return `interface ipTM of at least ${min}, the ${top} best of them`;
}

module.exports = { MIN_INTERFACE_IPTM, TOP, BEST_OPTIONS, rankByInterface, pickBest, ruleText };
