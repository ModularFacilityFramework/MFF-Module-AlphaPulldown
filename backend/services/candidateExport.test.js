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
