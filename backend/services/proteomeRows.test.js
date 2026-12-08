const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// A frontend file with no imports, loaded as it is.
const load = () => {
  const source = fs.readFileSync(path.join(__dirname, '../../frontend/utils/proteomeRows.js'), 'utf8');
  return import(`data:text/javascript,${encodeURIComponent(source)}`);
};

const row = (upid, organism, more) => ({ upid, organism, ...more });
const listed = [
  row('UP000000625', 'Escherichia coli', { suggestedName: 'Escherichia coli K12', emblFeatures: true }),
  { upid: 'UP000001584', suggestedName: 'Mycobacterium tuberculosis H37Rv', emblFeatures: false, error: 'timeout' }
];
const held = [
  { upid: 'UP000000625', summary: row('UP000000625', 'recorded coli') },
  { upid: 'UP000001584', summary: row('UP000001584', 'Mycobacterium tuberculosis', { proteinCount: 3997 }) },
  { upid: 'UP000002311', summary: row('UP000002311', 'Saccharomyces cerevisiae', { release: '2026_04' }) },
  { upid: 'UP000002311', summary: row('UP000002311', 'Saccharomyces cerevisiae', { release: '2026_03' }) }
];
const ids = rows => rows.map(r => r.upid);

test('one row per proteome: listed, held and found together', async () => {
  const { proteomeRows } = await load();
  const found = { q: 'human', results: [row('UP000005640', 'Homo sapiens'), row('UP000000625', 'again')] };
  const rows = proteomeRows({ listed, held, found, query: '' });
  assert.deepStrictEqual(ids(rows), ['UP000000625', 'UP000001584', 'UP000005640', 'UP000002311']);
  assert.strictEqual(rows[0].suggestedName, 'Escherichia coli K12');
  // the newest held release speaks for a proteome held twice
  assert.strictEqual(rows[3].release, '2026_04');
});

test('a listed proteome UniProt did not answer for is filled from the library', async () => {
  const { proteomeRows } = await load();
  const filled = proteomeRows({ listed, held, found: null, query: '' })[1];
  assert.strictEqual(filled.error, undefined);
  assert.strictEqual(filled.proteinCount, 3997);
  assert.strictEqual(filled.suggestedName, 'Mycobacterium tuberculosis H37Rv');
});

test('typing narrows the table; a search also brings in what UniProt found', async () => {
  const { proteomeRows } = await load();
  assert.deepStrictEqual(ids(proteomeRows({ listed, held, found: null, query: 'coli k12' })), ['UP000000625']);
  assert.deepStrictEqual(ids(proteomeRows({ listed, held, found: null, query: 'up000002311' })), ['UP000002311']);
  const found = { q: '9606', results: [row('UP000005640', 'Homo sapiens')] };
  assert.deepStrictEqual(ids(proteomeRows({ listed, held, found, query: ' 9606 ' })), ['UP000005640']);
  // the answer to other words is not shown for these
  assert.deepStrictEqual(ids(proteomeRows({ listed, held, found, query: 'coli' })), ['UP000000625']);
});

test('before UniProt has answered the held proteomes are there', async () => {
  const { proteomeRows } = await load();
  assert.deepStrictEqual(ids(proteomeRows({ listed: null, held, found: null, query: '' })), ['UP000000625', 'UP000001584', 'UP000002311']);
});

test('what a search found is narrowed by the words typed after it, and kept whole while the box still holds the search', async () => {
  const { narrowedHits, kindOf, kindOrder } = await load();
  const results = [
    { upid: 'UP000002438', organism: 'Pseudomonas aeruginosa (strain PAO1)', isReference: true },
    { upid: 'UP000024265', organism: 'Pseudomonas aeruginosa PAO1-GFP', proteomeType: 'Non Reference proteome' },
    { upid: 'UP000000001', organism: 'Pseudomonas putida', proteomeType: 'Excluded' }
  ];
  const found = { q: 'pseudomonas', results };
  assert.strictEqual(narrowedHits(found, 'pseudomonas').length, 3);
  assert.deepStrictEqual(narrowedHits(found, 'pseudomonas pao1').map(r => r.upid), ['UP000002438', 'UP000024265']);
  assert.strictEqual(narrowedHits(null, 'x').length, 0);
  assert.deepStrictEqual(results.map(kindOf), [0, 1, 2]);
  assert.ok(kindOrder(results[0], 'b') < kindOrder(results[1], 'a'));
});

test('the warnings of the rows become marks, explained once', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../frontend/utils/proteomeWarningTags.js'), 'utf8');
  const { tagsOf, legendFor } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  const rows = [
    { upid: 'UP1', warnings: [{ code: 'no_reviewed', text: 'No reviewed (Swiss-Prot) entries: ...' }, { code: 'non_reference', text: 'x' }] },
    { upid: 'UP2', warnings: [{ code: 'no_reviewed', text: 'again' }, { code: 'very_large', text: 'big' }] },
    { upid: 'UP3' }
  ];
  assert.deepStrictEqual(tagsOf(rows[0]).map(t => t.label), ['No reviewed']);
  assert.deepStrictEqual(legendFor(rows).map(l => l.code), ['no_reviewed', 'very_large']);
});
