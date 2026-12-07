// The folds of a screen: one fold is the bait unit plus one candidate (or a
// control without one) in chosen copy numbers. Pure functions.
//
// Patterns (what the user picks):
//   as_defined          the bait as the Bait tab defines it, candidate x1
//   bait_monomer        every bait chain x1 (the cheap first look), candidate x1
//   candidate_oligomer  { copies: n } the bait as defined, candidate x n
//   mixed               { total: n } a bait of ONE kind of chain: every split of
//                       n between bait and candidate, plus the same-size
//                       controls (bait x n alone once, each candidate x n alone)
//   free                { bait: b, candidate: c } exact numbers: every bait
//                       chain's copies times b (b x1 chain for a one-chain
//                       bait), the candidate x c
// A fold line for AlphaPulldown's custom mode reads "name,copies;name,copies".
// Size is the total residues of the fold (every copy counted), the limit of
// the card's memory, not a count of chains.

const PATTERN_KINDS = ['as_defined', 'bait_monomer', 'candidate_oligomer', 'mixed', 'free'];
const MAX_COPIES_PER_CHAIN = 50;
const MAX_FOLDS = 50000;

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function patternLabel(p) {
  switch (p.kind) {
    case 'as_defined': return 'Bait as defined, candidate x1';
    case 'bait_monomer': return 'Bait chains x1, candidate x1';
    case 'candidate_oligomer': return `Bait as defined, candidate x${p.copies}`;
    case 'mixed': return `Mixed oligomer of ${p.total} (every split)`;
    case 'free': return `Bait x${p.bait}, candidate x${p.candidate}`;
    default: return p.kind;
  }
}

// What is wrong with the patterns, as sentences ('' list when fine).
function patternProblems(patterns, bait) {
  const problems = [];
  if (!Array.isArray(patterns) || patterns.length === 0) return ['Choose at least one pattern.'];
  const whole = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
  patterns.forEach((p, i) => {
    const at = `Pattern ${i + 1}`;
    if (!p || !PATTERN_KINDS.includes(p.kind)) { problems.push(`${at} is not a known pattern.`); return; }
    if (p.kind === 'candidate_oligomer' && !whole(p.copies, 2, MAX_COPIES_PER_CHAIN)) problems.push(`${at}: the candidate's copies must be a whole number from 2 to ${MAX_COPIES_PER_CHAIN}.`);
    if (p.kind === 'mixed') {
      if (!whole(p.total, 2, MAX_COPIES_PER_CHAIN)) problems.push(`${at}: the total size must be a whole number from 2 to ${MAX_COPIES_PER_CHAIN}.`);
      if (bait.length !== 1) problems.push(`${at}: a mixed oligomer needs a bait of one kind of chain; this bait has ${bait.length}.`);
    }
    if (p.kind === 'free') {
      if (!whole(p.bait, 1, MAX_COPIES_PER_CHAIN) || !whole(p.candidate, 1, MAX_COPIES_PER_CHAIN)) problems.push(`${at}: copies must be whole numbers from 1 to ${MAX_COPIES_PER_CHAIN}.`);
    }
  });
  return problems;
}

// chains: [{ name, copies, length, role }]. A protein named twice (a candidate
// that is also a bait chain) is one chain with the copies added.
function merged(chains) {
  const byName = new Map();
  for (const c of chains) {
    const known = byName.get(c.name);
    if (known) known.copies += c.copies;
    else byName.set(c.name, { ...c });
  }
  return [...byName.values()];
}

function specOf(chains) {
  return chains.map(c => `${c.name},${c.copies}`).join(';');
}

function oneFold(pattern, candidate, control, chains, maxResidues) {
  const joined = merged(chains);
  const residues = joined.reduce((sum, c) => sum + c.length * c.copies, 0);
  return {
    pattern: patternLabel(pattern),
    candidate: candidate ? candidate.name : null,
    control,
    chains: joined.map(c => ({ name: c.name, copies: c.copies, length: c.length, role: c.role, ...(c.sequence ? { sequence: c.sequence } : {}) })),
    residues,
    spec: specOf(joined),
    tooBig: maxResidues > 0 && residues > maxResidues
  };
}

// bait: [{ name, length, copies }]; candidates: [{ name, length }];
// maxResidues: 0 means no limit. Returns { folds, problems, summary }.
function buildFolds({ bait, candidates, patterns, maxResidues = 0 }) {
  const problems = patternProblems(patterns, bait);
  if (!bait.length) problems.push('The bait has no chains.');
  for (const c of [...bait, ...candidates]) if (!SAFE_NAME.test(c.name)) problems.push(`The name "${c.name}" cannot be written in a fold list.`);
  if (problems.length > 0) return { folds: [], problems, summary: summarise([], maxResidues) };

  const baitAs = (times, flatten) => bait.map(b => ({ name: b.name, length: b.length, sequence: b.sequence, copies: flatten ? times : b.copies * times, role: 'bait' }));
  const folds = [];
  const seen = new Set();
  const add = fold => {
    if (seen.has(fold.spec)) return;
    seen.add(fold.spec);
    folds.push(fold);
  };
  for (const pattern of patterns) {
    for (const cand of candidates) {
      const as = copies => ({ name: cand.name, length: cand.length, sequence: cand.sequence, copies, role: 'candidate' });
      if (pattern.kind === 'as_defined') add(oneFold(pattern, cand, null, [...baitAs(1, false), as(1)], maxResidues));
      if (pattern.kind === 'bait_monomer') add(oneFold(pattern, cand, null, [...baitAs(1, true), as(1)], maxResidues));
      if (pattern.kind === 'candidate_oligomer') add(oneFold(pattern, cand, null, [...baitAs(1, false), as(pattern.copies)], maxResidues));
      if (pattern.kind === 'free') add(oneFold(pattern, cand, null, [...baitAs(pattern.bait, false), as(pattern.candidate)], maxResidues));
      if (pattern.kind === 'mixed') {
        for (let b = 1; b < pattern.total; b += 1) {
          add(oneFold(pattern, cand, null, [{ ...baitAs(b, true)[0] }, as(pattern.total - b)], maxResidues));
        }
        add(oneFold(pattern, cand, 'candidate', [as(pattern.total)], maxResidues));
      }
    }
    if (pattern.kind === 'mixed') add(oneFold(pattern, null, 'bait', [baitAs(pattern.total, true)[0]], maxResidues));
    if (folds.length > MAX_FOLDS) {
      return { folds: [], problems: [`That makes more than ${MAX_FOLDS} folds. Choose fewer candidates or patterns.`], summary: summarise([], maxResidues) };
    }
  }
  return { folds, problems: [], summary: summarise(folds, maxResidues) };
}

function summarise(folds, maxResidues) {
  const real = folds.filter(f => !f.tooBig);
  return {
    total: folds.length,
    toRun: real.length,
    tooBig: folds.length - real.length,
    controls: folds.filter(f => f.control).length,
    largest: folds.reduce((m, f) => Math.max(m, f.residues), 0),
    residues: real.reduce((sum, f) => sum + f.residues, 0),
    maxResidues
  };
}

module.exports = { PATTERN_KINDS, MAX_FOLDS, MAX_COPIES_PER_CHAIN, patternLabel, patternProblems, buildFolds };
