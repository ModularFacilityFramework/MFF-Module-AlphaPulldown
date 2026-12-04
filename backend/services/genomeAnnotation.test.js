// Reading the genome annotation and UniProt's table, and tying proteins to
// their genes. All the text here is made up in the shape the sources use.
const test = require('node:test');
const assert = require('node:assert');
const { parseGff, proteinsBySequence, mapProteins } = require('./genomeAnnotation');
const ncbi = require('./ncbiAssembly');
const annotation = require('./uniprotAnnotation');

const row = (...cols) => cols.join('\t');
const GFF = [
  '##gff-version 3',
  '##sequence-region chr1 1 10000',
  row('chr1', 'x', 'region', '1', '10000', '.', '+', '.', 'ID=chr1;Is_circular=true'),
  row('chr1', 'x', 'gene', '2000', '2900', '.', '+', '.', 'ID=gene-T2;gene=bbb;locus_tag=T2'),
  row('chr1', 'x', 'CDS', '2000', '2900', '.', '+', '0', 'ID=cds-AAA00002.1;Parent=gene-T2;protein_id=AAA00002.1;product=second%2C protein'),
  row('chr1', 'x', 'gene', '100', '1000', '.', '+', '.', 'ID=gene-T1;gene=aaa;locus_tag=T1'),
  row('chr1', 'x', 'CDS', '100', '1000', '.', '+', '0', 'ID=cds-AAA00001.1;Parent=gene-T1;Dbxref=UniProtKB/Swiss-Prot:P00001;protein_id=AAA00001.1'),
  row('chr1', 'x', 'pseudogene', '3000', '3500', '.', '-', '.', 'ID=gene-T3;locus_tag=T3'),
  row('chr1', 'x', 'gene', '4000', '4100', '.', '-', '.', 'ID=gene-T4;locus_tag=T4;gene_biotype=tRNA'),
  row('chr1', 'x', 'tRNA', '4000', '4100', '.', '-', '.', 'ID=rna-T4;Parent=gene-T4;product=tRNA-Ala'),
  // eukaryote shape: the CDS hangs on an mRNA, in two pieces
  row('chr2', 'x', 'gene', '10', '900', '.', '+', '.', 'ID=gene-E1;locus_tag=E1'),
  row('chr2', 'x', 'mRNA', '10', '900', '.', '+', '.', 'ID=rna-E1;Parent=gene-E1'),
  row('chr2', 'x', 'CDS', '10', '300', '.', '+', '0', 'ID=cds-E1;Parent=rna-E1;protein_id=AAA00005.1'),
  row('chr2', 'x', 'CDS', '600', '900', '.', '+', '0', 'ID=cds-E1;Parent=rna-E1;protein_id=AAA00005.1'),
  '##FASTA',
  row('chr1', 'x', 'gene', '9000', '9100', '.', '+', '.', 'ID=gene-no;locus_tag=NO')
].join('\n');

test('genes are read in genome order, with strand, replicon and products', () => {
  const genome = parseGff(GFF);
  assert.deepStrictEqual(genome.genes.map(g => g.locusTag), ['T1', 'T2', 'T3', 'T4', 'E1']);
  assert.deepStrictEqual(genome.replicons.map(r => [r.id, r.length, r.circular, r.genes.length]), [['chr1', 10000, true, 4], ['chr2', 900, false, 1]]);
  assert.strictEqual(genome.genes[1].product, 'second, protein');
  assert.strictEqual(genome.genes[2].pseudo, true);
  assert.strictEqual(genome.genes[2].strand, '-');
  assert.strictEqual(genome.genes[3].product, 'tRNA-Ala');
  assert.deepStrictEqual(genome.genes[4].proteinIds, ['AAA00005.1']);
});

test('a protein is placed by protein id, accession, locus tag, then identical sequence', () => {
  const genome = parseGff(GFF);
  const bySequence = proteinsBySequence('>AAA00002.1 x\nMKKK\n>AAA00005.1 y\nMAAA\n');
  const { genesOf, counts } = mapProteins([
    { accession: 'Q1', sequence: 'X', proteinIds: ['ZZZ99999.1', 'AAA00001.1'] },
    { accession: 'P00001', sequence: 'X' },
    { accession: 'Q3', sequence: 'X', locusTags: ['t3'] },
    { accession: 'UPI1', sequence: 'MAAA' },
    { accession: 'Q9', sequence: 'MWWW', proteinIds: [], locusTags: ['none'] }
  ], genome, bySequence);
  assert.deepStrictEqual([...genesOf.entries()], [['Q1', [0]], ['P00001', [0]], ['Q3', [2]], ['UPI1', [4]]]);
  assert.deepStrictEqual(counts, { proteinId: 1, accession: 1, locusTag: 1, sequence: 1, unplaced: 1 });
});

test('only an assembly id of the known shape becomes an address, and only on the one host', () => {
  assert.strictEqual(ncbi.parentUrl('GCA_000005845.2'), 'https://ftp.ncbi.nlm.nih.gov/genomes/all/GCA/000/005/845/');
  for (const bad of ['', null, 'GCA_5845.2', 'GCA_000005845.2/../..', 'https://example.org/x']) assert.strictEqual(ncbi.parentUrl(bad), null);
  const listing = '<a href="GCA_000005845.1_ASMa/">x</a><a href="GCA_000005845.2_ASMb/">y</a><a href="../">z</a>';
  assert.strictEqual(ncbi.folderIn(listing, 'GCA_000005845.2'), 'GCA_000005845.2_ASMb');
  assert.strictEqual(ncbi.folderIn(listing, 'GCA_000005845.3'), null);
  assert.deepStrictEqual([...ncbi.checksums('0123456789abcdef0123456789abcdef  ./a.gff.gz\nrubbish\n')], [['a.gff.gz', '0123456789abcdef0123456789abcdef']]);
});

test('a UniProt row becomes names, terms, location groups and transmembrane counts', () => {
  const values = {
    accession: 'P00001',
    reviewed: 'reviewed',
    protein_name: 'Sample porin (Other name)',
    gene_primary: 'porA',
    gene_synonym: 'old1 old2',
    gene_oln: 'T1 JT1',
    keyword: 'Cell outer membrane;Porin;Signal',
    go_c: 'outer membrane-bounded periplasmic space [GO:0030288]',
    go_p: 'ion transport [GO:0006811]',
    xref_interpro_full: '"IPR000001; Sample_dom.";"IPR000002; Other_dom.";',
    xref_pfam_full: '"PF00001; Sample; 1.";',
    cc_function: 'FUNCTION: Lets things through (PubMed:1). {ECO:0000269|PubMed:1}.',
    cc_subcellular_location: 'SUBCELLULAR LOCATION: Cell outer membrane {ECO:0000269|PubMed:1}; Multi-pass membrane protein. Note=Seen in the cytoplasm once.',
    ft_transmem: 'TRANSMEM 1..9; /note="Helical"; /evidence="x"; TRANSMEM 20..29; /note="Beta stranded"',
    ft_signal: 'SIGNAL 1..21; /evidence="x"',
    xref_embl_full: '"U00001; AAA00001.1; -; Genomic_DNA.";"X00001; -; -; mRNA.";'
  };
  const tsv = `Header\n${annotation.FIELDS.map(f => values[f] || '').join('\t')}\n`;
  const record = annotation.parseTable(tsv).get('P00001');
  assert.strictEqual(record.reviewed, true);
  assert.strictEqual(record.name, 'Sample porin');
  assert.strictEqual(record.gene, 'porA');
  assert.deepStrictEqual(record.synonyms, ['old1', 'old2']);
  assert.deepStrictEqual(record.locusTags, ['T1', 'JT1']);
  assert.deepStrictEqual(record.proteinIds, ['AAA00001.1']);
  assert.deepStrictEqual(record.interpro, [{ id: 'IPR000001', name: 'Sample_dom' }, { id: 'IPR000002', name: 'Other_dom' }]);
  assert.deepStrictEqual(record.pfam, [{ id: 'PF00001', name: 'Sample' }]);
  assert.deepStrictEqual(record.go.component, [{ id: 'GO:0030288', name: 'outer membrane-bounded periplasmic space' }]);
  assert.strictEqual(record.functionText, 'Lets things through (PubMed:1).');
  assert.strictEqual(record.location, 'Cell outer membrane; Multi-pass membrane protein');
  assert.strictEqual(record.helices, 1);
  assert.strictEqual(record.strands, 1);
  // the note's "cytoplasm" does not count, nor "outer membrane-bounded"
  assert.deepStrictEqual(record.locations, ['membrane', 'outer_membrane', 'periplasm', 'tm', 'signal']);
  const bare = annotation.describeRow({ accession: 'Q1', reviewed: 'unreviewed' });
  assert.deepStrictEqual(bare.locations, ['unknown']);
});
