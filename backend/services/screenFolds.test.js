const test = require('node:test');
const assert = require('node:assert');
const { buildFolds, patternProblems } = require('./screenFolds');

const bait = [{ name: 'OmpF', length: 340, copies: 3 }];
const candidates = [{ name: 'ColE9', length: 582 }, { name: 'P2', length: 100 }];

test('the bait as defined with each candidate x1', () => {
  const { folds, summary } = buildFolds({ bait, candidates, patterns: [{ kind: 'as_defined' }] });
  assert.deepStrictEqual(folds.map(f => f.spec), ['OmpF,3;ColE9,1', 'OmpF,3;P2,1']);
  assert.strictEqual(folds[0].residues, 340 * 3 + 582);
  assert.strictEqual(summary.total, 2);
});

test('the bait monomer ignores the bait copies', () => {
  const { folds } = buildFolds({ bait, candidates: [candidates[0]], patterns: [{ kind: 'bait_monomer' }] });
  assert.deepStrictEqual(folds.map(f => f.spec), ['OmpF,1;ColE9,1']);
});

test('a candidate oligomer', () => {
  const { folds } = buildFolds({ bait, candidates: [candidates[1]], patterns: [{ kind: 'candidate_oligomer', copies: 2 }] });
  assert.deepStrictEqual(folds.map(f => f.spec), ['OmpF,3;P2,2']);
});

test('a mixed oligomer of 3 is every split plus the same-size controls', () => {
  const { folds, summary } = buildFolds({ bait, candidates: [candidates[1]], patterns: [{ kind: 'mixed', total: 3 }] });
  assert.deepStrictEqual(folds.map(f => f.spec), ['OmpF,1;P2,2', 'OmpF,2;P2,1', 'P2,3', 'OmpF,3']);
  assert.deepStrictEqual(folds.map(f => f.control), [null, null, 'candidate', 'bait']);
  assert.strictEqual(summary.controls, 2);
});

test('the bait control is made once however many candidates there are', () => {
  const { folds } = buildFolds({ bait, candidates, patterns: [{ kind: 'mixed', total: 2 }] });
  assert.strictEqual(folds.filter(f => f.control === 'bait').length, 1);
  assert.strictEqual(folds.filter(f => f.control === 'candidate').length, 2);
});

test('a mixed oligomer needs a bait of one kind of chain', () => {
  const two = [{ name: 'A', length: 10, copies: 1 }, { name: 'B', length: 10, copies: 1 }];
  const { folds, problems } = buildFolds({ bait: two, candidates, patterns: [{ kind: 'mixed', total: 3 }] });
  assert.strictEqual(folds.length, 0);
  assert.match(problems.join(' '), /one kind of chain/);
});

test('a free pattern multiplies every bait chain', () => {
  const two = [{ name: 'A', length: 10, copies: 2 }, { name: 'B', length: 20, copies: 1 }];
  const { folds } = buildFolds({ bait: two, candidates: [candidates[1]], patterns: [{ kind: 'free', bait: 2, candidate: 3 }] });
  assert.strictEqual(folds[0].spec, 'A,4;B,2;P2,3');
});

test('a candidate that is also a bait chain adds to that chain', () => {
  const { folds } = buildFolds({ bait, candidates: [{ name: 'OmpF', length: 340 }], patterns: [{ kind: 'as_defined' }] });
  assert.strictEqual(folds[0].spec, 'OmpF,4');
});

test('size is total residues; folds above the limit are marked, not dropped', () => {
  const { folds, summary } = buildFolds({ bait, candidates, patterns: [{ kind: 'as_defined' }], maxResidues: 1500 });
  assert.deepStrictEqual(folds.map(f => f.tooBig), [true, false]);
  assert.strictEqual(summary.toRun, 1);
  assert.strictEqual(summary.tooBig, 1);
  assert.strictEqual(summary.largest, 340 * 3 + 582);
});

test('the same fold from two patterns is kept once', () => {
  const { folds } = buildFolds({ bait: [{ name: 'A', length: 5, copies: 1 }], candidates: [candidates[1]], patterns: [{ kind: 'as_defined' }, { kind: 'bait_monomer' }] });
  assert.strictEqual(folds.length, 1);
});

test('wrong patterns and unsafe names are explained', () => {
  assert.match(patternProblems([], bait).join(' '), /at least one/);
  assert.match(patternProblems([{ kind: 'nope' }], bait).join(' '), /not a known/);
  assert.match(patternProblems([{ kind: 'candidate_oligomer', copies: 1 }], bait).join(' '), /2 to 50/);
  const { problems } = buildFolds({ bait: [{ name: 'a;b', length: 1, copies: 1 }], candidates, patterns: [{ kind: 'as_defined' }] });
  assert.match(problems.join(' '), /cannot be written/);
});
