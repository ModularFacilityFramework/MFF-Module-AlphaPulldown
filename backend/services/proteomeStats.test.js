const test = require('node:test');
const assert = require('node:assert');
const { createAccumulator } = require('./proteomeStats');

// a whole table given as text, fed to the accumulator line by line as the download does
function countTable(text) {
  const acc = createAccumulator();
  for (const line of String(text).split(/\r?\n/)) acc.addLine(line);
  return acc.result();
}

const HEADER = ['Entry', 'Reviewed', 'Protein existence', 'Annotation', 'Keywords',
  'Gene Ontology (biological process)', 'Gene Ontology (cellular component)', 'Gene Ontology (molecular function)'].join('\t');
const row = (...cells) => cells.join('\t');

const TABLE = [
  HEADER,
  row('P1', 'reviewed', 'Evidence at protein level', '5.0', 'Membrane;Cell inner membrane;Transmembrane;Reference proteome', 'transport [GO:0006810]', 'plasma membrane [GO:0005886]', ''),
  row('P2', 'reviewed', 'Evidence at transcript level', '3.0', 'Cytoplasm;Transferase;Reference proteome', 'metabolic process [GO:0008152]; transport [GO:0006810]', '', 'transferase activity [GO:0016740]'),
  row('P3', 'unreviewed', 'Inferred from homology', '1.0', 'Secreted;Periplasm', '', '', ''),
  row('P4', 'unreviewed', 'Predicted', '1.0', '', '', '', ''),
  row('P5', 'unreviewed', 'Uncertain', '2.0', 'Membrane', '', '', ''),
  ''
].join('\n');

test('the existence levels and annotation scores are counted per entry', () => {
  const r = countTable(TABLE);
  assert.strictEqual(r.entries, 5);
  assert.deepStrictEqual(r.existence, { protein: 1, transcript: 1, homology: 1, predicted: 1, uncertain: 1 });
  assert.deepStrictEqual(r.annotationScore, { 5: 1, 3: 1, 1: 2, 2: 1 });
});

test('subcellular location groups count an entry once however many keywords it has', () => {
  const groups = Object.fromEntries(countTable(TABLE).locationGroups.map(g => [g.group, g.count]));
  assert.strictEqual(groups.Membrane, 2); // P1 (three keywords) and P5
  assert.strictEqual(groups.Cytoplasm, 1);
  assert.strictEqual(groups.Secreted, 1);
  assert.strictEqual(groups.Periplasm, 1);
  assert.strictEqual(groups.Nucleus, 0);
});

test('the top keywords leave out the one every entry carries', () => {
  const kws = countTable(TABLE).topKeywords;
  assert.ok(!kws.some(k => k.keyword === 'Reference proteome'));
  assert.deepStrictEqual(kws[0], { keyword: 'Membrane', count: 2, reviewed: 1 });
});

test('GO terms are counted per aspect with their ids', () => {
  const go = countTable(TABLE).go;
  assert.deepStrictEqual(go.process[0], { term: 'transport', id: 'GO:0006810', count: 2, reviewed: 2 });
  assert.deepStrictEqual(go.component, [{ term: 'plasma membrane', id: 'GO:0005886', count: 1, reviewed: 1 }]);
  assert.deepStrictEqual(go.function, [{ term: 'transferase activity', id: 'GO:0016740', count: 1, reviewed: 1 }]);
});

test('every classification count says how much comes from curated entries', () => {
  const r = countTable(TABLE);
  assert.strictEqual(r.reviewedEntries, 2);
  const membrane = r.locationGroups.find(g => g.group === 'Membrane');
  assert.deepStrictEqual(membrane, { group: 'Membrane', count: 2, reviewed: 1 }); // P5 is automatic
});

test('proteins named Uncharacterized are counted, curated and not', () => {
  const header = ['Entry', 'Reviewed', 'Protein names'].join('\t');
  const r = countTable([
    header,
    row('A', 'unreviewed', 'Uncharacterized protein'),
    row('B', 'reviewed', 'Uncharacterized protein YifB'),
    row('C', 'unreviewed', 'Uncharacterised MFS transporter'),
    row('D', 'reviewed', 'Kinase (Uncharacterized protein p1)')
  ].join('\n'));
  assert.deepStrictEqual(r.uncharacterized, { count: 3, reviewed: 1 });
});
