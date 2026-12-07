// The stoichiometry choices of a screen, as the user sets them and as the
// server takes them. Pure, so it is tested without a page.
export const DEFAULT_CHOICES = {
  asDefined: true,
  baitMonomer: false,
  candidateOligomer: { on: false, copies: 2 },
  mixed: { on: false, total: 3 },
  free: []
};

// A remembered value that no longer fits is dropped for the default.
export function validChoices(value) {
  return !!value && typeof value === 'object'
    && typeof value.asDefined === 'boolean' && typeof value.baitMonomer === 'boolean'
    && value.candidateOligomer && typeof value.candidateOligomer.on === 'boolean'
    && value.mixed && typeof value.mixed.on === 'boolean' && Array.isArray(value.free);
}

const whole = v => Number.isInteger(Number(v)) && Number(v) >= 1;

export function patternsOf(choices) {
  const list = [];
  if (choices.asDefined) list.push({ kind: 'as_defined' });
  if (choices.baitMonomer) list.push({ kind: 'bait_monomer' });
  if (choices.candidateOligomer.on) list.push({ kind: 'candidate_oligomer', copies: Number(choices.candidateOligomer.copies) });
  if (choices.mixed.on) list.push({ kind: 'mixed', total: Number(choices.mixed.total) });
  choices.free.filter(f => whole(f.bait) && whole(f.candidate)).forEach(f => list.push({ kind: 'free', bait: Number(f.bait), candidate: Number(f.candidate) }));
  return list;
}

// How a state of a fold reads.
export const STATE_TEXT = {
  pending: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', oom: 'Out of memory', stopped: 'Stopped', too_big: 'Too big, skipped'
};

// One column of AlphaJudge's row, found by (part of) its name, whatever the case.
export function judgeValue(judge, names) {
  if (!judge) return null;
  const keys = Object.keys(judge);
  for (const name of names) {
    const exact = keys.find(k => k.toLowerCase() === name);
    if (exact && typeof judge[exact] === 'number') return judge[exact];
  }
  for (const name of names) {
    const part = keys.find(k => k.toLowerCase().includes(name) && typeof judge[k] === 'number');
    if (part) return judge[part];
  }
  return null;
}

export function formatScore(value, digits = 2) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '';
}

// The rows of the results table as CSV text (quotes doubled, empty for none).
export function foldsToCsv(folds) {
  const head = ['fold', 'candidate', 'description', 'pattern', 'control', 'residues', 'state', 'seconds', 'ipTM', 'pTM', 'ranking_score', 'interface_ipTM_best', 'interface_ipTM_mean', 'interface_PAE_min', 'ipSAE', 'pDockQ2', 'clash'];
  const cell = v => {
    const text = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = folds.map(f => {
    const s = f.scores || {};
    return [
      f.spec, f.candidate, f.candidateDescription, f.pattern, f.control, f.residues, f.state, f.seconds,
      s.iptm, s.ptm, s.rankingScore, s.interfaceIptmBest, s.interfaceIptmMean, s.interfacePaeMinBest,
      judgeValue(s.judge, ['ipsae']), judgeValue(s.judge, ['pdockq2']), s.hasClash
    ].map(cell).join(',');
  });
  return `${[head.join(','), ...lines].join('\n')}\n`;
}
