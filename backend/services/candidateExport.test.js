// The files and the methods text made from a candidate list.
const test = require('node:test');
const assert = require('node:assert');
const exporter = require('./candidateExport');
const filters = require('./candidateFilters');

const row = extra => ({
  accession: 'P1', entry: 'P1_X', name: 'Protein, "one"', gene: 'aaa', locusTag: 'T1', position: { replicon: 'c', start: 10, end: 90, strand: '-' },
  relation: { genes: -2, bp: 40, sameStrand: true }, reviewed: true, length: 61, location: '', helices: 0, signal: false, function: '=1+1', why: ['a', 'b'], ...extra
});

test('CSV quotes what needs it and keeps a formula as text', () => {
  const csv = exporter.toCsv([row()]);
  assert.ok(csv.startsWith('﻿Accession,'));
  const line = csv.split('\r\n')[1];
  assert.strictEqual(line, 'P1,P1_X,"Protein, ""one""",aaa,T1,c,10,90,-,-2,40,yes,yes,61,,0,no,\'=1+1,a; b');
});

test('FASTA has a UniProt style header and only the listed proteins', () => {
  const fasta = exporter.toFasta([row(), row({ accession: 'P2' })], new Map([['P1', 'M'.repeat(70)]]));
  assert.strictEqual(fasta, `>sp|P1|P1_X Protein, "one" GN=aaa LT=T1\n${'M'.repeat(60)}\n${'M'.repeat(10)}\n`);
});

test('file names carry the date day month year', () => {
  assert.strictEqual(exporter.fileName('Near the bait: ß/1', 'csv', new Date(2026, 11, 4, 12)), 'candidates_Near_the_bait_1_04-12-2026.csv');
});

test('the methods text records each filter, its settings and its counts', () => {
  const definition = filters.normalizeDefinition({
    neighbourhood: { on: true, mode: 'kb', kb: 5 }, operon: { on: true, maxGap: 70 },
    function: { on: true, text: 'transport, sugar', terms: [{ type: 'pfam', id: 'PF00001', label: 'Sample' }] }
  });
  const steps = [
    { key: 'start', count: 10, reviewed: 4, unreviewed: 6 },
    { key: 'neighbourhood', count: 5, reviewed: 3, unreviewed: 2 },
    { key: 'operon', count: 3, reviewed: 2, unreviewed: 1 },
    { key: 'function', count: 1, reviewed: 1, unreviewed: 0, evidence: { curated: 1, automatic: 0 } },
    { key: 'final', count: 1, reviewed: 1, unreviewed: 0 }
  ];
  const text = exporter.methodsText({
    proteome: { upid: 'UP000000001', organism: 'Made up', release: '2026_04', releaseDate: '2026-11-04', subset: 'all', isoforms: false },
    annotation: { fetchedAt: '2026-12-04T10:00:00Z', assembly: { id: 'GCA_000000001.1' }, genome: { status: 'ok' }, uniprot: { status: 'ok', release: '2026_04' } },
    definition, steps, anchors: [{ placed: true, gene: 'aaa', locusTag: 'T1' }], rows: [row({ why: [] })], removed: [], ids: { total: 0, matched: 0, unmatched: [] }
  }, 'My bait');
  for (const part of ['bait My bait', 'UP000000001', 'release 2026_04, 04/11/2026', '10 proteins (4 reviewed, 6 unreviewed)', 'GCA_000000001.1',
    'retrieved on 04/12/2026', 'aaa T1', 'within 5 kb', 'at most 70 bp', 'a prediction', '"transport", "sugar"', 'Sample (pfam PF00001)',
    '1 matched on curated and 0 on automatic', 'The final list holds 1 protein (1 reviewed, 0 unreviewed).']) {
    assert.ok(text.includes(part), `${part} in ${text}`);
  }
  assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}/);
});

// A list saved before the chromosome filter (0.1.85) and the hand-added proteins:
// its stored definition has neither key. Reading and exporting such a list
// returned 500 in production ("Cannot read properties of undefined (reading 'ids')").
test('a list saved by an older version still gives its methods text, and a damaged one does not crash', () => {
  const oldDefinition = {
    includeBait: false, anchors: null,
    neighbourhood: { on: true, mode: 'genes', genes: 10, sameStrandOnly: false },
    operon: { on: false, maxGap: 100 },
    function: { on: false, text: '', fields: ['name'], terms: [] },
    location: { on: false, categories: [], minTm: 1 },
    text: { on: false, query: '' },
    reviewedOnly: false, ids: { text: '', mode: 'add' }, added: [], removed: []
  };
  const result = {
    proteome: { upid: 'UP000000625', organism: 'Escherichia coli', release: '2026_04', subset: 'all', isoforms: false },
    steps: [
      { key: 'start', count: 4400, reviewed: 700, unreviewed: 3700 },
      { key: 'neighbourhood', count: 20, reviewed: 10, unreviewed: 10 },
      { key: 'final', count: 20, reviewed: 10, unreviewed: 10 }
    ],
    rows: [row()]
  };
  const stored = exporter.storedResult({ result_json: JSON.stringify(result), definition_json: JSON.stringify(oldDefinition) });
  assert.deepStrictEqual(stored.definition.chromosome, { on: false, ids: [] });
  assert.deepStrictEqual(stored.definition.outside, []);
  const text = exporter.methodsText(stored, 'Bait');
  assert.match(text, /genes within 10 genes/);
  assert.doesNotMatch(text, /chromosome/);
  // raw, without storedResult, the exporter itself also copes
  assert.doesNotThrow(() => exporter.methodsText({ ...result, definition: oldDefinition }, 'Bait'));
  // nothing usable stored: empty text and empty rows, not an error
  const empty = exporter.storedResult({ result_json: 'not json', definition_json: null });
  assert.deepStrictEqual([empty.rows, empty.steps], [[], []]);
  assert.strictEqual(exporter.methodsText(empty, 'Bait'), '');
  assert.strictEqual(exporter.methodsText({ ...result, steps: [] }, 'Bait'), '');
});
