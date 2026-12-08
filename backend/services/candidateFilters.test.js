// The candidate filters on a small made-up genome: nine genes on a circle.
const test = require('node:test');
const assert = require('node:assert');
const { parseGff } = require('./genomeAnnotation');
const { describeRow } = require('./uniprotAnnotation');
const filters = require('./candidateFilters');

// [start, end, strand] of genes g1..g9 on a circle of 10000 bases
const PLACES = [
  [100, 1000, '+'], [1020, 1900, '+'], [1950, 2900, '+'], // g1 g2 g3: close together
  [3500, 4000, '+'], // g4: a 599-base gap
  [4010, 5000, '-'], // g5: other strand
  [5020, 6000, '-'], [6500, 7000, '+'], [7500, 8000, '+'], [9800, 9990, '+'] // g9 ends just before the origin
];

function model({ annotated = true, circular = true } = {}) {
  const lines = ['##sequence-region c 1 10000', `c\tx\tregion\t1\t10000\t.\t+\t.\tID=c${circular ? ';Is_circular=true' : ''}`];
  PLACES.forEach(([start, end, strand], i) => {
    lines.push(`c\tx\tgene\t${start}\t${end}\t.\t${strand}\t.\tID=g${i + 1};locus_tag=T${i + 1};gene=gen${i + 1}`);
  });
  const genome = parseGff(lines.join('\n'));
  const entries = PLACES.map((p, i) => ({ accession: `P${i + 1}`, entry: `P${i + 1}_X`, gene: `gen${i + 1}`, description: `Protein ${i + 1}`, reviewed: i % 2 === 0, length: 100 + i }));
  const annotation = new Map(!annotated ? [] : entries.map((e, i) => [e.accession, describeRow({
    accession: e.accession,
    reviewed: e.reviewed ? 'reviewed' : 'unreviewed',
    protein_name: i === 1 ? 'Sugar transport permease' : `Protein ${i + 1}`,
    gene_primary: e.gene,
    gene_oln: `T${i + 1}`,
    keyword: i < 3 ? 'Transport;Membrane' : 'Hydrolase',
    cc_subcellular_location: i === 1 ? 'SUBCELLULAR LOCATION: Cell inner membrane.' : i === 2 ? 'SUBCELLULAR LOCATION: Periplasm.' : '',
    ft_transmem: i === 1 ? 'TRANSMEM 1..9; /note="Helical"; TRANSMEM 11..20; /note="Helical"' : '',
    xref_pfam_full: i === 3 ? '"PF00001; Sample; 1.";' : ''
  })]));
  const genesOf = new Map(entries.map((e, i) => [e.accession, [i]]));
  return { entries, annotation, genome, genesOf };
}

const picked = result => result.rows.map(r => r.accession);
const step = (result, key) => result.steps.find(s => s.key === key);

test('with no filter on, nothing comes from the genome by itself', () => {
  const result = filters.evaluate(model(), {}, ['P2']);
  assert.deepStrictEqual(picked(result), []);
  assert.deepStrictEqual(result.steps.map(s => [s.key, s.count]), [['start', 9], ['bait', 8], ['final', 0]]);
  assert.deepStrictEqual([step(result, 'start').reviewed, step(result, 'start').unreviewed], [5, 4]);
});

test('neighbourhood by genes and by distance, with strand and the circle', () => {
  const near = filters.evaluate(model(), { neighbourhood: { on: true, genes: 2 } }, ['P1']);
  // two genes either way, round the origin: P2, P3 and P9, P8
  assert.deepStrictEqual(picked(near), ['P2', 'P3', 'P8', 'P9']);
  const p9 = near.rows.find(r => r.accession === 'P9');
  assert.deepStrictEqual([p9.relation.genes, p9.relation.bp, p9.relation.sameStrand], [-1, 109, true]);
  assert.match(p9.why[0], /^neighbour: 1 gene upstream of gen1 \(109 bp, same strand\)$/);

  assert.deepStrictEqual(picked(filters.evaluate(model({ circular: false }), { neighbourhood: { on: true, genes: 2 } }, ['P1'])), ['P2', 'P3']);

  const byDistance = filters.evaluate(model(), { neighbourhood: { on: true, mode: 'kb', kb: 1 } }, ['P1']);
  assert.deepStrictEqual(picked(byDistance), ['P2', 'P3', 'P9']);

  const strand = filters.evaluate(model(), { neighbourhood: { on: true, genes: 4, sameStrandOnly: true } }, ['P4']);
  assert.ok(!picked(strand).includes('P5') && !picked(strand).includes('P6'));

  // downstream follows the bait gene's strand
  const reverse = filters.evaluate(model(), { neighbourhood: { on: true, genes: 1 } }, ['P5']);
  assert.deepStrictEqual(reverse.rows.map(r => [r.accession, r.relation.genes]), [['P4', 1], ['P6', -1]]);
});

test('the predicted operon stops at a strand change or a wide gap, and the threshold is used', () => {
  const run = maxGap => picked(filters.evaluate(model(), { operon: { on: true, maxGap } }, ['P2']));
  assert.deepStrictEqual(run(100), ['P1', 'P3']);
  assert.deepStrictEqual(run(110), ['P1', 'P3', 'P9']); // across the origin, a gap of 109
  assert.deepStrictEqual(run(600), ['P1', 'P3', 'P4', 'P9']); // P8 is 1799 bases further
  assert.deepStrictEqual(run(10), []);
});

test('annotation filters narrow one another and say how much was curated', () => {
  const result = filters.evaluate(model(), {
    function: { on: true, text: 'transport' },
    location: { on: true, categories: ['periplasm', 'tm'], minTm: 2 }
  }, ['P1']);
  assert.deepStrictEqual(picked(result), ['P2', 'P3']);
  assert.deepStrictEqual(step(result, 'function').evidence, { curated: 1, automatic: 1 });
  assert.strictEqual(step(result, 'location').count, 2);
  assert.deepStrictEqual(result.rows[0].why, ['function: "transport" in protein name', 'location: 2 transmembrane helices']);
  const term = filters.evaluate(model(), { function: { on: true, terms: [{ type: 'pfam', id: 'PF00001', label: 'Sample' }] } }, []);
  assert.deepStrictEqual(picked(term), ['P4']);
  assert.deepStrictEqual(filters.suggestTerms(model(), 'samp').map(t => [t.type, t.id, t.count, t.reviewed]), [['pfam', 'PF00001', 1, 0]]);
});

test('text search, reviewed only, pasted ids, hand picks and removals', () => {
  const text = filters.evaluate(model(), { text: { on: true, query: 'gen3, sugar' }, reviewedOnly: true }, []);
  assert.deepStrictEqual(picked(text), ['P3']);

  const result = filters.evaluate(model(), {
    neighbourhood: { on: true, genes: 1 },
    ids: { text: 'T7, gen8 nothing P2_X' },
    added: ['P6', 'not-there'],
    removed: ['P3']
  }, ['P2']);
  assert.deepStrictEqual(picked(result), ['P1', 'P6', 'P7', 'P8']);
  assert.deepStrictEqual(result.ids, { total: 4, matched: 3, unmatched: ['nothing'] }); // P2_X is the bait: matched, left out
  assert.deepStrictEqual(result.rows.map(r => r.source), ['filter', 'hand', 'ids', 'ids']);
  assert.deepStrictEqual(result.removed, [{ accession: 'P3', gene: 'gen3' }]);

  const keep = filters.evaluate(model(), { neighbourhood: { on: true, genes: 2 }, ids: { text: 'gen3 gen7', mode: 'keep' } }, ['P2']);
  assert.deepStrictEqual(picked(keep), ['P3']);
  assert.deepStrictEqual(filters.parseIdText('>sp|P12345|X_Y words\nMKKK\n>T1 other'), ['P12345', 'T1']);
});

test('without annotation only neighbourhood, operon, ids and hand picks work, and it says so', () => {
  const result = filters.evaluate(model({ annotated: false }), {
    neighbourhood: { on: true, genes: 1 }, function: { on: true, text: 'x' }, location: { on: true, categories: ['membrane'] }, text: { on: true, query: 'gen1' }
  }, ['P2']);
  assert.deepStrictEqual(picked(result), ['P1', 'P3']);
  assert.strictEqual(result.warnings.length, 3);
  assert.match(result.warnings[0], /has no UniProt annotation/);
});

test('without a placed bait gene the neighbourhood is not applied; another anchor can be chosen', () => {
  const none = filters.evaluate(model(), { neighbourhood: { on: true, genes: 1 } }, []);
  assert.deepStrictEqual(picked(none), []);
  assert.match(none.warnings[0], /choose the bait gene/);
  const chosen = filters.evaluate(model(), { neighbourhood: { on: true, genes: 1 }, anchors: ['P7'] }, []);
  assert.deepStrictEqual(picked(chosen), ['P6', 'P8']);
});

test('a definition is cut to the known shape and ranges', () => {
  const d = filters.normalizeDefinition({ neighbourhood: { on: 1, genes: 1e9, kb: -3, mode: 'x' }, location: { categories: ['tm', 'nope'] }, ids: { text: 'a'.repeat(400000) }, added: 'x', extra: 1 });
  assert.deepStrictEqual(d.neighbourhood, { on: true, mode: 'genes', genes: 500, kb: 0.1, sameStrandOnly: false });
  assert.deepStrictEqual(d.location.categories, ['tm']);
  assert.strictEqual(d.ids.text.length, 200000);
  assert.deepStrictEqual(d.added, []);
  assert.strictEqual(d.extra, undefined);
});

test('proteins are found for picking by hand, an exact gene name first', () => {
  assert.deepStrictEqual(filters.searchProteins(model(), 'gen3').map(p => p.accession), ['P3']);
  assert.deepStrictEqual(filters.searchProteins(model(), 'protein 4').map(p => p.accession), ['P4']);
  assert.deepStrictEqual(filters.searchProteins(model(), 't2').map(p => p.accession), ['P2']);
  assert.deepStrictEqual(filters.searchProteins(model(), 'x'), []);
});

// two replicons: chr (P1..P3), plasmid (P4, P5); P6 has no gene on the genome
function twoReplicons() {
  const lines = ['##sequence-region chr 1 5000', '##sequence-region plas 1 3000'];
  [['chr', 100, 400], ['chr', 600, 900], ['chr', 1200, 1500], ['plas', 100, 400], ['plas', 600, 900]].forEach(([seq, s, e], i) => {
    lines.push(`${seq}\tx\tgene\t${s}\t${e}\t.\t+\t.\tID=g${i + 1};locus_tag=T${i + 1};gene=gen${i + 1}`);
  });
  const genome = parseGff(lines.join('\n'));
  const entries = Array.from({ length: 6 }, (_, i) => ({ accession: `P${i + 1}`, entry: `P${i + 1}_X`, gene: `gen${i + 1}`, description: `Protein ${i + 1}`, reviewed: i < 4, length: 100 }));
  const genesOf = new Map(entries.slice(0, 5).map((e, i) => [e.accession, [i]]));
  return { entries, annotation: new Map(), genome, genesOf };
}

test('the chromosome filter keeps proteins of the ticked replicons and counts each', () => {
  const none = filters.evaluate(twoReplicons(), {}, []);
  assert.deepStrictEqual(none.chromosomes.list.map(c => [c.id, c.genes, c.candidates]), [['chr', 3, 3], ['plas', 2, 2]]);
  assert.strictEqual(none.chromosomes.unplaced, 1);
  assert.deepStrictEqual(picked(none), []);

  const plasmid = filters.evaluate(twoReplicons(), { chromosome: { on: true, ids: ['plas'] } }, []);
  assert.deepStrictEqual(picked(plasmid), ['P4', 'P5']);
  assert.match(plasmid.rows[0].why[0], /^chromosome: plas$/);

  const both = filters.evaluate(twoReplicons(), { chromosome: { on: true, ids: ['plas', 'unplaced'] } }, []);
  assert.deepStrictEqual(picked(both).sort(), ['P4', 'P5', 'P6']);

  // combined with another filter, and the counts say what the other filters leave
  const reviewed = filters.evaluate(twoReplicons(), { reviewedOnly: true, chromosome: { on: true, ids: ['chr'] } }, []);
  assert.deepStrictEqual(picked(reviewed), ['P1', 'P2', 'P3']);
  assert.deepStrictEqual(reviewed.chromosomes.list.map(c => c.candidates), [3, 1]);
  assert.strictEqual(reviewed.chromosomes.unplaced, 0);
});

test('a chromosome filter with nothing ticked, or no genome, is not applied and says so', () => {
  const empty = filters.evaluate(twoReplicons(), { chromosome: { on: true, ids: [] } }, []);
  assert.deepStrictEqual(picked(empty), []);
  assert.match(empty.warnings[0], /^Chromosome was not applied/);
  const noGenome = { ...twoReplicons(), genome: null, genesOf: new Map() };
  const result = filters.evaluate(noGenome, { chromosome: { on: true, ids: ['chr'] } }, []);
  assert.match(result.warnings[0], /genome annotation is not available/);
  assert.deepStrictEqual(result.chromosomes.list, []);
});
