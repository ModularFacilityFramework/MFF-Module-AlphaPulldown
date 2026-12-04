const test = require('node:test');
const assert = require('node:assert');
const { warningsFor, estimateDownloadBytes, formatBytes } = require('./proteomeWarnings');

const GOOD = {
  upid: 'UP000000625', isReference: true, excluded: false, redundant: false, exclusionReasons: [],
  proteinCount: 4403, reviewedCount: 4403, busco: { score: 100, duplicated: 4, total: 440 }
};
const codes = card => warningsFor(card).map(w => w.code);

test('a reference proteome with reviewed entries and good BUSCO has nothing to warn about', () => {
  assert.deepStrictEqual(warningsFor(GOOD), []);
  assert.deepStrictEqual(warningsFor(null), []);
});

test('a non-reference proteome with no reviewed entries is said so in plain words', () => {
  const w = warningsFor({ ...GOOD, isReference: false, proteinCount: 5475, reviewedCount: 0 });
  assert.deepStrictEqual(w.map(x => x.code), ['non_reference', 'no_reviewed']);
  assert.match(w[0].text, /not a reference proteome/);
  assert.match(w[1].text, /No reviewed \(Swiss-Prot\) entries/);
  assert.match(w[1].text, /Candidates filters/);
});

test('few reviewed entries give the number and the percentage', () => {
  const w = warningsFor({ ...GOOD, proteinCount: 5056, reviewedCount: 100 });
  assert.deepStrictEqual(w.map(x => x.code), ['few_reviewed']);
  assert.match(w[0].text, /100 of 5,056 \(2\.0%\)/);
  assert.deepStrictEqual(codes({ ...GOOD, proteinCount: 1000, reviewedCount: 100 }), []);
  // when UniProt gives no count, nothing is said
  assert.deepStrictEqual(codes({ ...GOOD, reviewedCount: null }), []);
});

test('low BUSCO completeness and high duplication are separate warnings', () => {
  assert.deepStrictEqual(codes({ ...GOOD, busco: { score: 72, duplicated: 3, total: 400 } }), ['low_busco']);
  assert.deepStrictEqual(codes({ ...GOOD, busco: { score: 98, duplicated: 60, total: 400 } }), ['high_duplication']);
  assert.deepStrictEqual(codes({ ...GOOD, busco: null }), []);
});

test('redundant and excluded proteomes are flagged, with the reasons UniProt gives', () => {
  const ex = warningsFor({ ...GOOD, isReference: false, excluded: true, exclusionReasons: ['contaminated'] });
  assert.deepStrictEqual(ex.map(x => x.code), ['excluded']);
  assert.match(ex[0].text, /contaminated/);
  const red = warningsFor({ ...GOOD, isReference: false, redundant: true, redundantTo: 'UP000000001' });
  assert.deepStrictEqual(red.map(x => x.code), ['redundant']);
  assert.match(red[0].text, /UP000000001/);
});

test('a very large proteome says its size is an estimate and what its features need', () => {
  const w = warningsFor({ ...GOOD, proteinCount: 45000, reviewedCount: 45000 });
  assert.deepStrictEqual(w.map(x => x.code), ['very_large']);
  assert.match(w[0].text, /45,000 proteins/);
  assert.match(w[0].text, /estimate/);
  assert.match(w[0].text, /one database search per protein/);
});

test('the download size is estimated from the entry count', () => {
  assert.strictEqual(estimateDownloadBytes(1000), 460000);
  assert.strictEqual(estimateDownloadBytes(undefined), 0);
  assert.strictEqual(formatBytes(2 * 1024 * 1024), '2.0 MB');
  assert.strictEqual(formatBytes(3 * 1024 ** 3), '3.0 GB');
});
