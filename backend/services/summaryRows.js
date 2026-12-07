// The Summary of a screen: one row per finished fold of a candidate with the
// screen's scores, where the fold stands among all of them (percentiles), what
// each ABCFold engine said about it and whether they agree. Pure functions;
// nothing here reads a file or asks a module.
const shortlist = require('./screenShortlist');

const finite = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Percentile of each value among the present ones (0 to 1, ties share), null for none.
function percentileOf(values) {
  const present = values.filter(v => v !== null);
  return values.map(v => {
    if (v === null) return null;
    const less = present.filter(x => x < v).length;
    const equal = present.filter(x => x === v).length;
    return (less + 0.5 * equal) / present.length;
  });
}

// Ranks 1..n of the values, ties sharing their average rank.
function ranksOf(values) {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array(values.length);
  let at = 0;
  while (at < order.length) {
    let end = at;
    while (end + 1 < order.length && order[end + 1].v === order[at].v) end += 1;
    const rank = (at + end) / 2 + 1;
    for (let k = at; k <= end; k += 1) ranks[order[k].i] = rank;
    at = end + 1;
  }
  return ranks;
}

// Spearman rank correlation of paired values, null for fewer than 3 pairs or no spread.
function spearman(xs, ys) {
  if (xs.length < 3) return null;
  const a = ranksOf(xs);
  const b = ranksOf(ys);
  const mean = v => v.reduce((s, x) => s + x, 0) / v.length;
  const ma = mean(a);
  const mb = mean(b);
  let top = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i += 1) {
    top += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da === 0 || db === 0 ? null : top / Math.sqrt(da * db);
}

// The engine's numbers of one job: ABCFold may add a version to its name.
function engineEntry(job, key) {
  return ((job && job.engines) || []).find(e => e.engine === key || String(e.engine).startsWith(key)) || null;
}

// folds: [{ ord, candidate, candidateDescription, pattern, spec, residues, control, state, outsideGenome, scores }]
// jobs: Map fold ord -> { state, engines: [...] } (the newest modelling job of that fold)
// rule: the shortlist rule; members: ords on the shortlist; engineKeys: engines asked for.
function buildSummary({ folds, jobs, rule: ruleIn, members = [], engineKeys = [] }) {
  const { rule } = shortlist.cleanRule(ruleIn || {});
  const ranking = shortlist.rankFolds(folds, rule);
  const byOrd = new Map(ranking.map(r => [r.ord, r]));
  const done = folds.filter(f => f.state === 'done' && !f.control && f.scores);
  const col = {
    interfaceIptm: percentileOf(done.map(f => shortlist.criteriaOf(f.scores).interfaceIptm)),
    ipsae: percentileOf(done.map(f => shortlist.criteriaOf(f.scores).ipsae)),
    pdockq2: percentileOf(done.map(f => shortlist.criteriaOf(f.scores).pdockq2)),
    pae: percentileOf(done.map(f => { const p = shortlist.criteriaOf(f.scores).pae; return p === null ? null : -p; }))
  };
  const cutoff = rule.minIptm === null ? 0 : rule.minIptm;
  const memberSet = new Set(members);
  const keys = new Set(engineKeys);
  jobs.forEach(job => (job.engines || []).forEach(e => { const k = ['alphafold3', 'boltz', 'chai1', 'openfold3', 'protenix'].find(x => String(e.engine).startsWith(x)); if (k) keys.add(k); }));
  const engines = [...keys];

  const rows = done.map((f, i) => {
    const r = byOrd.get(f.ord) || {};
    const job = jobs.get(f.ord) || null;
    const perEngine = {};
    let run = 0;
    let passing = 0;
    engines.forEach(key => {
      const e = engineEntry(job, key);
      if (!e) { perEngine[key] = null; return; }
      const passes = finite(e.iptm) === null ? null : e.iptm >= cutoff;
      perEngine[key] = { iptm: finite(e.iptm), ptm: finite(e.ptm), interfaceIptm: finite(e.interfaceIptm), rankingScore: finite(e.rankingScore), clash: e.clash === undefined ? null : e.clash, interfaceChecked: !!e.interfaceChecked, passes };
      if (passes !== null) { run += 1; if (passes) passing += 1; }
    });
    const screenPasses = !!r.passes;
    const flags = [];
    if (f.outsideGenome) flags.push('outside_genome');
    if (!job) flags.push('not_modelled');
    else if (run > 0 && ((screenPasses && passing < run) || (!screenPasses && passing === run))) flags.push('engines_disagree');
    if (f.scores.hasClash || Object.values(perEngine).some(e => e && e.clash)) flags.push('clash');
    return {
      ord: f.ord, candidate: f.candidate, description: f.candidateDescription || '', pattern: f.pattern, spec: f.spec, residues: f.residues,
      criteria: shortlist.criteriaOf(f.scores), iptm: finite(f.scores.iptm), ptm: finite(f.scores.ptm),
      percentiles: { interfaceIptm: col.interfaceIptm[i], ipsae: col.ipsae[i], pdockq2: col.pdockq2[i], pae: col.pae[i] },
      composite: r.composite === undefined ? null : r.composite, rank: r.rank === undefined ? null : r.rank,
      passes: screenPasses, why: r.why || [], onShortlist: memberSet.has(f.ord),
      modelled: !!job, jobState: job ? job.state : null,
      engines: perEngine, enginesRun: run, enginesPassing: passing, flags
    };
  });

  // how well each engine's interface ipTM follows the screen's, over the folds both have
  const agreement = engines.map(key => {
    const xs = [];
    const ys = [];
    rows.forEach(r => {
      const e = r.engines[key];
      if (e && e.interfaceIptm !== null && r.criteria.interfaceIptm !== null) { xs.push(r.criteria.interfaceIptm); ys.push(e.interfaceIptm); }
    });
    return { engine: key, n: xs.length, rho: spearman(xs, ys) };
  });

  const controls = folds.filter(f => f.control).map(f => ({
    ord: f.ord, control: f.control, pattern: f.pattern, spec: f.spec, residues: f.residues, state: f.state,
    criteria: f.scores ? shortlist.criteriaOf(f.scores) : null, iptm: f.scores ? finite(f.scores.iptm) : null
  }));
  return { engines, rows, controls, agreement, cutoff, counts: { done: rows.length, modelled: rows.filter(r => r.modelled).length, onShortlist: rows.filter(r => r.onShortlist).length, notDone: folds.filter(f => f.state !== 'done' && !f.control).length } };
}

module.exports = { percentileOf, ranksOf, spearman, engineEntry, buildSummary };
