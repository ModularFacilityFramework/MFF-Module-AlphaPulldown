const test = require('node:test');
const assert = require('node:assert');
const { rankByInterface, pickBest, ruleText } = require('./bestPick');

const fold = (ord, score, extra = {}) => ({ ord, candidate: `P${ord}`, state: 'done', control: null, scores: score === null ? {} : { interfaceIptmBest: score }, ...extra });

test('the ranking holds finished folds with the score, best first, ties by fold number', () => {
  const ranked = rankByInterface([fold(1, 0.5), fold(2, 0.9), fold(3, 0.9), fold(4, null), fold(5, 0.7, { state: 'failed' }), fold(6, 0.8, { control: 'neg' })]);
  assert.deepStrictEqual(ranked.map(r => [r.ord, r.rank]), [[2, 1], [3, 2], [1, 3]]);
});

test('only folds at or above the least score go, at most the top ten', () => {
  const many = Array.from({ length: 14 }, (_, i) => fold(i + 1, 0.95 - i * 0.01));
  assert.strictEqual(pickBest(many).length, 10);
  assert.deepStrictEqual(pickBest([fold(1, 0.6), fold(2, 0.59)]).map(r => r.ord), [1]);
});

test('none go when none pass', () => {
  assert.deepStrictEqual(pickBest([fold(1, 0.3), fold(2, 0.2)]), []);
  assert.deepStrictEqual(pickBest([]), []);
});

test('the rule is told in words', () => {
  assert.match(ruleText(), /0\.6.*10/);
});
