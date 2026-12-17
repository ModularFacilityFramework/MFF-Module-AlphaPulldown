const test = require('node:test');
const assert = require('node:assert');
const {
  sanitizeName, parseFasta, uniqueNames, formatFasta, validateSequence
} = require('./fastaTools');

const SEQ = 'MQGSVTEFLKPRLVDIEQVSSTHAKVTLEP';

test('sanitizeName keeps file-safe characters only', () => {
  assert.strictEqual(sanitizeName('sp|P0A7Z4|RPOA'), 'sp_P0A7Z4_RPOA');
  assert.strictEqual(sanitizeName('a b;c#d:e'), 'a_b_c_d_e');
  assert.strictEqual(sanitizeName('  --x--  '), 'x');
  assert.strictEqual(sanitizeName(''), '');
  assert.strictEqual(sanitizeName('a'.repeat(300)).length, 100);
});

test('parseFasta joins lines, upper-cases, drops whitespace and trailing *', () => {
  const records = parseFasta(`>one desc\r\nmqgs vtef\r\nLK*\r\n\r\n>two\r\nAAAA\r\n`);
  assert.deepStrictEqual(records, [
    { header: 'one desc', sequence: 'MQGSVTEFLK' },
    { header: 'two', sequence: 'AAAA' }
  ]);
});

test('parseFasta treats header-less text as one record', () => {
  assert.deepStrictEqual(parseFasta('MQGSVTEFLK\nPRLV'), [{ header: '', sequence: 'MQGSVTEFLKPRLV' }]);
  assert.deepStrictEqual(parseFasta(''), []);
});

test('validation reports bad characters and bad lengths', () => {
  assert.ok(validateSequence('MQGSVTEFLKB')[0].includes('B'));
  assert.ok(validateSequence('MQG').some(e => e.includes('shorter')));
  assert.ok(validateSequence('A'.repeat(20001)).some(e => e.includes('longer')));
  assert.deepStrictEqual(validateSequence(SEQ), []);
  assert.deepStrictEqual(validateSequence(''), ['empty sequence']);
});

test('uniqueNames numbers repeats', () => {
  const out = uniqueNames([{ name: 'A' }, { name: 'B' }, { name: 'A' }, { name: 'A' }]);
  assert.deepStrictEqual(out.map(e => e.name), ['A', 'B', 'A_2', 'A_3']);
});

test('FASTA output uses bare names and wraps at 60', () => {
  const fasta = formatFasta([{ name: 'P1', sequence: 'A'.repeat(130) }]);
  assert.strictEqual(fasta, `>P1\n${'A'.repeat(60)}\n${'A'.repeat(60)}\n${'A'.repeat(10)}\n`);
});

