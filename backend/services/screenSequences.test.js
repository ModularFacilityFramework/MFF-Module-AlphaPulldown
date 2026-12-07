const test = require('node:test');
const assert = require('node:assert');
const { screenRows, SOURCE } = require('./screenSequences');
const library = require('./libraryService');

const entries = [
  { accession: 'P00001', sequence: 'MKTAYIAK', description: 'Alpha' },
  { accession: 'P00002', sequence: 'MSLLPQRT', description: 'Beta' },
  { accession: 'P00003', sequence: 'MGGGAAAA', description: 'Gamma' }
];

test('the screen rows are tagged with their own source', () => {
  assert.strictEqual(SOURCE, 'screen');
});

test('a bait chain that is exactly a protein of the proteome is named by its accession', () => {
  const { rows } = screenRows({
    chains: [{ label: 'Alpha', accession: 'P00001', sequence: 'MKTAYIAK', copies: 2 }],
    entries, candidates: [{ accession: 'P00002' }]
  });
  assert.deepStrictEqual(rows[0], {
    role: 'bait', name: 'P00001', description: 'Alpha', sequence: 'MKTAYIAK', length: 8, copies: 2, accession: 'P00001', inProteome: true
  });
  assert.strictEqual(rows[1].role, 'candidate');
  assert.strictEqual(rows[1].name, 'P00002');
  assert.strictEqual(rows[1].inProteome, true);
});

test('an edited bait chain is not the proteome protein: own name, built for the project alone', () => {
  const { rows } = screenRows({
    chains: [{ label: 'Alpha K2A', accession: 'P00001', sequence: 'MATAYIAK', copies: 1 }],
    entries, candidates: [{ accession: 'P00002' }]
  });
  assert.strictEqual(rows[0].name, 'Alpha_K2A');
  assert.strictEqual(rows[0].accession, null);
  assert.strictEqual(rows[0].inProteome, false);
});

test('two chains with the same label get different names', () => {
  const { rows } = screenRows({
    chains: [
      { label: 'Own', accession: null, sequence: 'MAAA', copies: 1 },
      { label: 'Own', accession: null, sequence: 'MCCC', copies: 1 }
    ],
    entries, candidates: [{ accession: 'P00002' }]
  });
  assert.notStrictEqual(rows[0].name, rows[1].name);
});

test('candidates are listed once, and unknown accessions are reported', () => {
  const { rows, notFound } = screenRows({
    chains: [{ label: 'Own', accession: null, sequence: 'MAAA', copies: 1 }],
    entries, candidates: [{ accession: 'P00002' }, { accession: 'P00002' }, { accession: 'Q99999' }, { accession: 'P00003' }]
  });
  assert.deepStrictEqual(rows.filter(r => r.role === 'candidate').map(r => r.name), ['P00002', 'P00003']);
  assert.deepStrictEqual(notFound, ['Q99999']);
});

// existingSetDate: the template date of the set the proteome already has
const config = { featureSetTag: 'v1', libraryDir: '/x' };
const proteome = { id: 7, upid: 'UP000000001', release_name: '2026_01', release_date: '2026-01-01', subset: 'all', sha256: 'abc', tax_id: 1, organism: 'x' };
const settings = { data_dir: '/db', env_name: 'env' };

function fakeConn(rows) {
  return { query: async () => rows };
}

test('existingSetDate is null when the proteome has no set yet', async () => {
  assert.strictEqual(await library.existingSetDate(fakeConn([]), config, proteome, settings, async () => 0), null);
});

test('existingSetDate gives the date of the set with most features, ignoring sets of another build', async () => {
  const keyOf = date => library.setKeyOf(config, proteome, { ...settings, max_template_date: date });
  const rows = [
    { set_key: keyOf('2026-02-02'), max_template_date: '2026-02-02' },
    { set_key: keyOf('2026-01-01'), max_template_date: '2026-01-01' },
    { set_key: 'something-else', max_template_date: '2025-05-05' }
  ];
  const counts = { [keyOf('2026-02-02')]: 3, [keyOf('2026-01-01')]: 40, 'something-else': 999 };
  assert.strictEqual(await library.existingSetDate(fakeConn(rows), config, proteome, settings, async key => counts[key]), '2026-01-01');
});
