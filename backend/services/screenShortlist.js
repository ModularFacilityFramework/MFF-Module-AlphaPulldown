// Which folds of a screen go on to ABCFold. A rule filters on independent
// criteria and ranks what is left by the average percentile of the criteria
// inside the screen (so no single score dominates), then keeps the top N. The
// user may add and remove folds by hand; the shortlist is saved with its rule.
// Pure functions.
const DEFAULT_RULE = {
  minIptm: 0.6,
  minIpsae: null,
  minPdockq2: 0.23,
  maxInterfacePae: null,
  top: 20,
  onePerCandidate: true
};
const MAX_TOP = 200;

const finite = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const optional = (v, min, max) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : undefined));

// A rule from what a request holds; unusable values fall back to the default.
// Returns { rule, problems }.
function cleanRule(raw = {}) {
  const problems = [];
  const pick = (name, min, max, label) => {
    const given = Object.prototype.hasOwnProperty.call(raw, name) ? raw[name] : DEFAULT_RULE[name];
    const value = optional(given, min, max);
    if (value === undefined) { problems.push(`${label} must be a number from ${min} to ${max}, or empty.`); return DEFAULT_RULE[name]; }
    return value;
  };
  const top = Number.isInteger(Number(raw.top)) && Number(raw.top) >= 1 && Number(raw.top) <= MAX_TOP ? Number(raw.top) : DEFAULT_RULE.top;
  if (raw.top !== undefined && top !== Number(raw.top)) problems.push(`The number to keep must be a whole number from 1 to ${MAX_TOP}.`);
  return {
    rule: {
      minIptm: pick('minIptm', 0, 1, 'The least ipTM'),
      minIpsae: pick('minIpsae', 0, 1, 'The least ipSAE'),
      minPdockq2: pick('minPdockq2', 0, 1, 'The least pDockQ2'),
      maxInterfacePae: pick('maxInterfacePae', 0, 50, 'The most interface PAE'),
      top,
      onePerCandidate: raw.onePerCandidate === undefined ? DEFAULT_RULE.onePerCandidate : !!raw.onePerCandidate
    },
    problems
  };
}

// One column of AlphaJudge's row, found by (part of) its name, whatever the case.
function judgeValue(judge, names) {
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

// The numbers of a fold the rule works on.
function criteriaOf(scores) {
  const s = scores || {};
  return {
    iptm: finite(s.iptm),
    interfaceIptm: finite(s.interfaceIptmBest),
    ipsae: judgeValue(s.judge, ['interface_ipsae', 'ipsae']),
    pdockq2: judgeValue(s.judge, ['interface_pdockq2', 'pdockq2']),
    pae: finite(s.interfacePaeMinBest)
  };
}

function percentiles(values) {
  const present = values.filter(v => v !== null);
  return values.map(v => {
    if (v === null || present.length === 0) return null;
    const less = present.filter(x => x < v).length;
    const equal = present.filter(x => x === v).length;
    return (less + 0.5 * equal) / present.length;
  });
}

// folds: [{ ord, candidate, control, state, scores }]. Returns every finished
// non-control fold as { ord, candidate, criteria, passes, why, composite, rank }
// ordered best first; rank is set for the ones that pass (1 = best).
function rankFolds(folds, ruleIn) {
  const { rule } = cleanRule(ruleIn);
  const eligible = folds.filter(f => f.state === 'done' && !f.control && f.scores);
  const rows = eligible.map(f => ({ ord: f.ord, candidate: f.candidate, criteria: criteriaOf(f.scores) }));
  const columns = {
    interfaceIptm: percentiles(rows.map(r => r.criteria.interfaceIptm)),
    ipsae: percentiles(rows.map(r => r.criteria.ipsae)),
    pdockq2: percentiles(rows.map(r => r.criteria.pdockq2)),
    // a smaller error is better
    pae: percentiles(rows.map(r => (r.criteria.pae === null ? null : -r.criteria.pae)))
  };
  rows.forEach((r, i) => {
    const parts = Object.values(columns).map(col => col[i]).filter(v => v !== null);
    r.composite = parts.length ? parts.reduce((s, v) => s + v, 0) / parts.length : null;
    const why = [];
    const need = (value, min, label) => {
      if (min === null) return;
      if (value === null) why.push(`no ${label}`);
      else if (value < min) why.push(`${label} ${value.toFixed(2)} is below ${min}`);
    };
    need(r.criteria.iptm, rule.minIptm, 'ipTM');
    need(r.criteria.ipsae, rule.minIpsae, 'ipSAE');
    need(r.criteria.pdockq2, rule.minPdockq2, 'pDockQ2');
    if (rule.maxInterfacePae !== null) {
      if (r.criteria.pae === null) why.push('no interface PAE');
      else if (r.criteria.pae > rule.maxInterfacePae) why.push(`interface PAE ${r.criteria.pae.toFixed(1)} is above ${rule.maxInterfacePae}`);
    }
    r.why = why;
    r.passes = why.length === 0 && r.composite !== null;
  });
  rows.sort((a, b) => (b.composite === null) - (a.composite === null) || (b.composite || 0) - (a.composite || 0) || a.ord - b.ord);
  let rank = 0;
  const seen = new Set();
  rows.forEach(r => {
    r.rank = null;
    if (!r.passes) return;
    if (rule.onePerCandidate && seen.has(r.candidate)) return;
    seen.add(r.candidate);
    rank += 1;
    r.rank = rank;
  });
  return rows;
}

// The members the rule keeps, then the hand changes: [ord, ...]. added and
// removed are fold numbers; a fold both added and removed is removed.
function membersOf(folds, ruleIn, { added = [], removed = [] } = {}) {
  const { rule } = cleanRule(ruleIn);
  const chosen = rankFolds(folds, rule).filter(r => r.rank !== null && r.rank <= rule.top).map(r => r.ord);
  const known = new Set(folds.filter(f => f.state === 'done' && !f.control).map(f => f.ord));
  const result = new Set(chosen);
  added.filter(o => known.has(o)).forEach(o => result.add(o));
  removed.forEach(o => result.delete(o));
  return [...result].sort((a, b) => a - b);
}

module.exports = { DEFAULT_RULE, MAX_TOP, cleanRule, judgeValue, criteriaOf, rankFolds, membersOf };
