const test = require('node:test');
const assert = require('node:assert');
const { percentileOf, ranksOf, spearman, buildSummary } = require('./summaryRows');

const fold = (ord, candidate, iface, extra = {}) => ({
  ord, candidate, candidateDescription: `${candidate} protein`, pattern: 'bait x1 + candidate x1', spec: `${candidate},1`, residues: 500, control: null, state: 'done', outsideGenome: false,
  scores: { iptm: iface, interfaceIptmBest: iface, interfacePaeMinBest: 10 - 10 * iface, hasClash: false, judge: { ipsae: iface, pdockq2: iface / 2 } }, ...extra
});

test('percentiles and ranks share ties', () => {
  assert.deepStrictEqual(percentileOf([1, null, 3]), [0.25, null, 0.75]);
  assert.deepStrictEqual(ranksOf([5, 1, 5]), [2.5, 1, 2.5]);
});

test('spearman is 1 for the same order, -1 for the reverse, null for too few', () => {
  assert.strictEqual(spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  assert.strictEqual(spearman([1, 2, 3, 4], [4, 3, 2, 1]), -1);
  assert.strictEqual(spearman([1, 2], [1, 2]), null);
});

test('rows carry percentiles, rank, shortlist and engine agreement', () => {
  const folds = [fold(1, 'A', 0.9), fold(2, 'B', 0.7), fold(3, 'C', 0.3), fold(4, 'D', 0.8, { state: 'running', scores: null }), { ...fold(5, 'X', 0.5), control: 'bait' }];
  const jobs = new Map([
    [1, { state: 'COMPLETED', engines: [{ engine: 'boltz', iptm: 0.8, interfaceIptm: 0.85, rankingScore: 0.8, clash: false, interfaceChecked: false }] }],
    [2, { state: 'COMPLETED', engines: [{ engine: 'boltz', iptm: 0.4, interfaceIptm: 0.5, rankingScore: 0.4 }] }],
    [3, { state: 'COMPLETED', engines: [{ engine: 'boltz', iptm: 0.2, interfaceIptm: 0.1, rankingScore: 0.2 }] }]
  ]);
  const out = buildSummary({ folds, jobs, rule: {}, members: [1], engineKeys: ['alphafold3'] });
  assert.deepStrictEqual(out.engines.sort(), ['alphafold3', 'boltz']);
  assert.strictEqual(out.rows.length, 3);
  assert.strictEqual(out.counts.notDone, 1);
  assert.strictEqual(out.controls.length, 1);
  const a = out.rows.find(r => r.candidate === 'A');
  assert.strictEqual(a.rank, 1);
  assert.ok(a.percentiles.interfaceIptm > 0.8);
  assert.strictEqual(a.onShortlist, true);
  assert.strictEqual(a.engines.boltz.passes, true);
  assert.strictEqual(a.engines.alphafold3, null);
  assert.deepStrictEqual(a.flags, []);
  // B passes the screen (0.7 interface) but boltz gives ipTM 0.4: the engines disagree
  assert.ok(out.rows.find(r => r.candidate === 'B').flags.includes('engines_disagree'));
  assert.strictEqual(out.agreement.find(x => x.engine === 'boltz').n, 3);
  assert.strictEqual(out.agreement.find(x => x.engine === 'boltz').rho, 1);
});

test('a fold nobody modelled is flagged; outside the genome and clashes show', () => {
  const out = buildSummary({ folds: [fold(1, 'A', 0.9, { outsideGenome: true })], jobs: new Map(), rule: {} });
  assert.deepStrictEqual(out.rows[0].flags, ['outside_genome', 'not_modelled']);
  assert.strictEqual(out.rows[0].modelled, false);
});
