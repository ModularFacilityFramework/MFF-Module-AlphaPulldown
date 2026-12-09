const test = require('node:test');
const assert = require('node:assert');
const { cleanSequence, cleanOutside, outsideRows } = require('./outsideCandidates');

test('a pasted sequence loses its header, spaces and digits and must be residues', () => {
  assert.strictEqual(cleanSequence('>colE3 test\nmkvl aggt\n10 20\nPQR'), 'MKVLAGGTPQR');
  assert.strictEqual(cleanSequence('MK'), '');
  assert.strictEqual(cleanSequence('MKVL!!AGG'), '');
  assert.strictEqual(cleanSequence('M'.repeat(5001)), '');
});

test('the outside candidates are cut to shape, with each sequence once', () => {
  const list = cleanOutside([
    { name: ' ColE3 ', accession: 'p00646', description: 'Colicin-E3', organism: 'Escherichia coli', sequence: 'MKVLAGGTPQR' },
    { name: 'again', sequence: 'mkvlaggtpqr' },
    { name: '', accession: '', sequence: 'MKVLAGGTPQRS' },
    { name: 'bad', sequence: '12' },
    'x',
    { name: 'own', accession: 'not an accession', sequence: 'ACDEFGHIKLMN' }
  ]);
  assert.deepStrictEqual(list.map(x => [x.name, x.accession]), [['ColE3', 'P00646'], ['own', '']]);
  assert.deepStrictEqual(cleanOutside(null), []);
});

test('screen rows for them are named apart from proteome accessions and marked outside', () => {
  const taken = new Set(['ext_P00646']);
  const rows = outsideRows([{ name: 'ColE3', accession: 'P00646', organism: 'Escherichia coli', sequence: 'MKVLAGGTPQR' }, { name: 'my binder', sequence: 'ACDEFGHIKLMN' }], taken);
  assert.deepStrictEqual(rows.map(r => r.name), ['ext_P00646_2', 'ext_my_binder']);
  assert.ok(rows.every(r => r.outside && !r.inProteome && r.accession === null && r.role === 'candidate'));
  assert.match(rows[0].description, /outside the genome/);
  assert.strictEqual(rows[0].length, 11);
});

test('a definition keeps its outside proteins, and the screen rows add them after the genome candidates', () => {
  const { normalizeDefinition } = require('./candidateFilters');
  const { screenRows } = require('./screenSequences');
  const definition = normalizeDefinition({ outside: [{ name: 'ColE3', accession: 'P00646', sequence: 'MKVLAGGTPQR' }] });
  assert.strictEqual(definition.outside.length, 1);
  assert.deepStrictEqual(normalizeDefinition({}).outside, []);
  const { rows } = screenRows({
    chains: [{ label: 'A', accession: 'P1', sequence: 'MKV', copies: 1 }],
    entries: [{ accession: 'P2', sequence: 'MKVLL', description: 'x' }],
    candidates: [{ accession: 'P2' }],
    outside: definition.outside
  });
  assert.deepStrictEqual(rows.filter(r => r.role === 'candidate').map(r => [r.name, !!r.outside]), [['P2', false], ['ext_P00646', true]]);
});
