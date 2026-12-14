const test = require('node:test');
const assert = require('node:assert');
const { DEFAULT_RULE, cleanRule, rankFolds, membersOf, judgeValue, criteriaOf } = require('./screenShortlist');

const fold = (ord, candidate, s, extra = {}) => ({
  ord, candidate, control: null, state: 'done',
  scores: { iptm: s.iptm, interfaceIptmBest: s.ii, interfacePaeMinBest: s.pae, judge: { ipsae: s.ipsae, pdockq2: s.pq } }, ...extra
});

const folds = [
  fold(1, 'A', { iptm: 0.9, ii: 0.9, pae: 2, ipsae: 0.8, pq: 0.6 }),
  fold(2, 'B', { iptm: 0.7, ii: 0.6, pae: 5, ipsae: 0.4, pq: 0.3 }),
  fold(3, 'C', { iptm: 0.5, ii: 0.95, pae: 1, ipsae: 0.9, pq: 0.7 }),
  fold(4, 'D', { iptm: 0.8, ii: 0.2, pae: 20, ipsae: 0.1, pq: 0.1 }),
  fold(5, 'E', { iptm: 0.65, ii: 0.7, pae: 4, ipsae: 0.5, pq: 0.4 }),
  { ord: 6, candidate: 'F', control: null, state: 'running', scores: null },
  { ord: 7, candidate: null, control: 'bait', state: 'done', scores: { iptm: 0.99, interfaceIptmBest: null, judge: null } }
];

test('the default rule is the one decided: ipTM 0.6, pDockQ2 0.23, the top 20', () => {
  assert.deepStrictEqual(DEFAULT_RULE, { minIptm: 0.6, minIpsae: null, minPdockq2: 0.23, maxInterfacePae: null, top: 20, onePerCandidate: true });
  const { rule, problems } = cleanRule({});
  assert.deepStrictEqual(rule, DEFAULT_RULE);
  assert.deepStrictEqual(problems, []);
});

test('a bad value is reported and replaced by the default', () => {
  const { rule, problems } = cleanRule({ minIptm: 3, top: 0, minIpsae: '0.2' });
  assert.strictEqual(rule.minIptm, 0.6);
  assert.strictEqual(rule.top, 20);
  assert.strictEqual(rule.minIpsae, 0.2);
  assert.strictEqual(problems.length, 2);
  assert.strictEqual(cleanRule({ minIptm: '' }).rule.minIptm, null);
});

test('only finished folds that are not controls are ranked', () => {
  const rows = rankFolds(folds, DEFAULT_RULE);
  assert.deepStrictEqual(rows.map(r => r.ord).sort(), [1, 2, 3, 4, 5]);
});

test('the filter names why a fold does not pass', () => {
  const rows = rankFolds(folds, DEFAULT_RULE);
  const c = rows.find(r => r.ord === 3);
  assert.strictEqual(c.passes, false);
  assert.match(c.why.join(' '), /ipTM 0\.50 is below 0\.6/);
  assert.match(rows.find(r => r.ord === 4).why.join(' '), /pDockQ2 0\.10 is below 0\.23/);
  assert.strictEqual(rows.find(r => r.ord === 1).passes, true);
});

test('survivors are ranked by the average percentile, best first', () => {
  const rows = rankFolds(folds, DEFAULT_RULE).filter(r => r.rank !== null);
  assert.deepStrictEqual(rows.map(r => [r.ord, r.rank]), [[1, 1], [5, 2], [2, 3]]);
});

test('the top N and the hand changes', () => {
  assert.deepStrictEqual(membersOf(folds, { ...DEFAULT_RULE, top: 2 }), [1, 5]);
  assert.deepStrictEqual(membersOf(folds, { ...DEFAULT_RULE, top: 2 }, { added: [3, 99], removed: [1] }), [3, 5]);
  assert.deepStrictEqual(membersOf(folds, { ...DEFAULT_RULE, top: 2 }, { added: [1], removed: [1] }), [5]);
});

test('with no cut-offs every finished fold passes; criteria left empty never exclude', () => {
  const open = { minIptm: null, minIpsae: null, minPdockq2: null, maxInterfacePae: null, top: 20, onePerCandidate: true };
  assert.strictEqual(membersOf(folds, open).length, 5);
});

test('a fold with no value for an active criterion does not pass', () => {
  const missing = [fold(1, 'A', { iptm: 0.9, ii: 0.9, pae: 2, ipsae: undefined, pq: 0.6 })];
  assert.strictEqual(rankFolds(missing, { ...DEFAULT_RULE, minIpsae: 0.2 })[0].passes, false);
  assert.strictEqual(rankFolds(missing, DEFAULT_RULE)[0].passes, true);
});

test('one fold per candidate unless asked otherwise', () => {
  const two = [
    fold(1, 'A', { iptm: 0.9, ii: 0.9, pae: 2, ipsae: 0.8, pq: 0.6 }),
    fold(2, 'A', { iptm: 0.8, ii: 0.8, pae: 3, ipsae: 0.7, pq: 0.5 }),
    fold(3, 'B', { iptm: 0.7, ii: 0.7, pae: 4, ipsae: 0.6, pq: 0.4 })
  ];
  assert.deepStrictEqual(membersOf(two, DEFAULT_RULE), [1, 3]);
  assert.deepStrictEqual(membersOf(two, { ...DEFAULT_RULE, onePerCandidate: false }), [1, 2, 3]);
});

test('judge columns are found by name', () => {
  assert.strictEqual(judgeValue({ ipSAE_max: 0.5 }, ['ipsae']), 0.5);
  assert.strictEqual(judgeValue(null, ['ipsae']), null);
});

test('ipSAE and pDockQ2 are AlphaJudge\'s interface columns, not the setting that has ipsae in its name', () => {
  const judge = { ipsae_pae_cutoff: 10, 'pDockQ/mpDockQ': 0.3, interface_pDockQ2: 0.21, interface_ipSAE: 0.33 };
  const found = criteriaOf({ judge });
  assert.strictEqual(found.ipsae, 0.33);
  assert.strictEqual(found.pdockq2, 0.21);
});
