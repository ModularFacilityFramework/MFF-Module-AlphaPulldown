const test = require('node:test');
const assert = require('node:assert');
const u = require('./uniprotClient');

// Trimmed from the live answer for UP000000625 (UniProt 2026_04).
const RECORD = {
  id: 'UP000000625',
  description: 'Escherichia coli is a Gram-negative straight rod.',
  taxonomy: { scientificName: 'Escherichia coli (strain K12)', taxonId: 83333, mnemonic: 'ECOLI' },
  modified: '2026-07-07',
  proteomeType: 'Reference proteome',
  strain: 'K12 / MG1655 / ATCC 47076',
  components: [{ name: 'Chromosome', description: 'Escherichia coli str. K-12 substr. MG1655, complete genome.', proteinCount: 4403 }],
  citations: [{ id: '9278503', title: 'The complete genome sequence of Escherichia coli K-12.', authors: ['Blattner F.R.', 'Plunkett G. III', 'Bloch C.A.', 'Perna N.T.'], citationCrossReferences: [{ database: 'DOI', id: '10.1126/science.277.5331.1453' }] }],
  annotationScore: 5,
  superkingdom: 'bacteria',
  proteomeCompletenessReport: {
    buscoReport: { complete: 440, completeSingle: 436, completeDuplicated: 4, fragmented: 0, missing: 0, total: 440, lineageDb: 'enterobacterales_odb10 (2020-03-06)', score: 100 },
    cpdReport: { proteomeCount: 26943, status: 'Close to standard (low value)', confidence: 0 }
  },
  genomeAssembly: { assemblyId: 'GCA_000005845.2', genomeAssemblyUrl: 'https://www.ebi.ac.uk/ena/browser/view/GCA_000005845.2', level: 'full', source: 'ENA/EMBL' },
  geneCount: 4403,
  proteinCount: 4403,
  taxonLineage: [{ scientificName: 'cellular organisms', taxonId: 131567, rank: 'no rank', hidden: true }, { scientificName: 'Bacteria', taxonId: 2, rank: 'domain', hidden: false }],
  proteomeStatistics: { reviewedProteinCount: 4403, unreviewedProteinCount: 0, isoformProteinCount: 12 }
};

test('a UniProt proteome record becomes the ID card the module keeps', () => {
  const c = u.describeProteomeRecord(RECORD);
  assert.strictEqual(c.upid, 'UP000000625');
  assert.strictEqual(c.organism, 'Escherichia coli (strain K12)');
  assert.strictEqual(c.taxId, 83333);
  assert.strictEqual(c.isReference, true);
  assert.strictEqual(c.genomeAssembly.id, 'GCA_000005845.2');
  assert.strictEqual(c.genomeAssembly.url, 'https://www.ebi.ac.uk/ena/browser/view/GCA_000005845.2');
  assert.deepStrictEqual(c.components, [{ name: 'Chromosome', description: 'Escherichia coli str. K-12 substr. MG1655, complete genome.', proteinCount: 4403 }]);
  assert.strictEqual(c.geneCount, 4403);
  assert.deepStrictEqual([c.proteinCount, c.reviewedCount, c.unreviewedCount, c.isoformCount], [4403, 4403, 0, 12]);
  assert.deepStrictEqual(c.busco, { complete: 440, single: 436, duplicated: 4, fragmented: 0, missing: 0, total: 440, score: 100, lineage: 'enterobacterales_odb10' });
  assert.strictEqual(c.cpd.status, 'Close to standard (low value)');
  assert.deepStrictEqual(c.lineage.map(t => t.name), ['cellular organisms', 'Bacteria']);
  assert.strictEqual(c.citations[0].doi, '10.1126/science.277.5331.1453');
  assert.strictEqual(c.excluded, false);
  assert.strictEqual(c.redundant, false);
});

test('a non-reference, redundant or excluded proteome says so', () => {
  assert.strictEqual(u.describeProteomeRecord({ ...RECORD, proteomeType: 'Non Reference proteome' }).isReference, false);
  const red = u.describeProteomeRecord({ ...RECORD, proteomeType: 'Redundant proteome', redundantTo: 'UP000000001' });
  assert.deepStrictEqual([red.redundant, red.redundantTo, red.isReference], [true, 'UP000000001', false]);
  const ex = u.describeProteomeRecord({ ...RECORD, proteomeType: 'Excluded', exclusionReasons: ['Contaminated'] });
  assert.deepStrictEqual([ex.excluded, ex.exclusionReasons], [true, ['Contaminated']]);
});

test('a record with little in it does not break the card', () => {
  const c = u.describeProteomeRecord({ id: 'UP000000001' });
  assert.deepStrictEqual([c.organism, c.busco, c.genomeAssembly, c.reviewedCount, c.components], ['', null, null, null, []]);
});

test('the search box takes a proteome id, a taxon id or words of a name', () => {
  assert.strictEqual(u.proteomeSearchQuery('up000000625'), 'upid:UP000000625');
  assert.strictEqual(u.proteomeSearchQuery(' 83333 '), 'taxonomy_id:83333');
  assert.strictEqual(u.proteomeSearchQuery('escherichia "coli"'), 'escherichia coli');
});

test('a search for organism words asks for the reference proteomes first and needs every word', async () => {
  const asked = [];
  const realFetch = global.fetch;
  const record = (id, type) => ({ id, taxonomy: { scientificName: 'Pseudomonas aeruginosa' }, proteomeType: type });
  global.fetch = async url => {
    const query = new URL(url).searchParams.get('query');
    asked.push(query);
    const results = /AND NOT proteome_type:REFERENCE/.test(query)
      ? [record('UP001000001', 'Excluded'), record('UP000000002', 'Non Reference proteome')]
      : [record('UP000002438', 'Reference proteome')];
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ results }), text: async () => '' };
  };
  try {
    const found = await u.searchProteomes({ query: 'Pseudomonas aeruginosa' });
    assert.deepStrictEqual(found.map(p => p.upid), ['UP000002438', 'UP000000002', 'UP001000001']);
    assert.ok(asked.includes('(Pseudomonas AND aeruginosa) AND proteome_type:REFERENCE'));
    assert.ok(asked.includes('(Pseudomonas AND aeruginosa) AND NOT proteome_type:REFERENCE'));
  } finally {
    global.fetch = realFetch;
  }
});

test('a paged search lists every reference proteome first, then the others in pages, and counts them all', async () => {
  const realFetch = global.fetch;
  const rec = (id, type) => ({ id, taxonomy: { scientificName: 'Pseudomonas' }, proteomeType: type });
  const answer = (results, total, next) => ({
    ok: true,
    status: 200,
    headers: new Map([['x-total-results', String(total)], ...(next ? [['link', `<https://rest.uniprot.org/proteomes/search?query=x&cursor=${next}&size=2>; rel="next"`]] : [])]),
    json: async () => ({ results })
  });
  global.fetch = async url => {
    const params = new URL(url).searchParams;
    const query = params.get('query');
    const cursor = params.get('cursor');
    if (query.endsWith('proteome_type:REFERENCE')) {
      return cursor ? answer([rec('UP000000003', 'Reference proteome')], 3, '') : answer([rec('UP000000001', 'Reference proteome'), rec('UP000000002', 'Reference proteome')], 3, 'r2');
    }
    if (query.endsWith('proteome_type:NON_REFERENCE')) {
      return Number(params.get('size')) === 1 ? answer([rec('UP000000010', 'Non Reference proteome')], 3, 'n1')
        : cursor ? answer([rec('UP000000012', 'Non Reference proteome')], 3, '') : answer([rec('UP000000010', 'Non Reference proteome'), rec('UP000000011', 'Non Reference proteome')], 3, 'n2');
    }
    return Number(params.get('size')) === 1 ? answer([rec('UP000000020', 'Excluded')], 1, '') : answer([rec('UP000000020', 'Excluded')], 1, '');
  };
  try {
    const first = await u.searchProteomesPaged({ query: 'pseudomonas', size: 2 });
    assert.deepStrictEqual(first.results.map(p => p.upid), ['UP000000001', 'UP000000002', 'UP000000003']);
    assert.strictEqual(first.total, 7);
    assert.strictEqual(first.referenceTotal, 3);
    const second = await u.searchProteomesPaged({ query: 'pseudomonas', size: 2, more: first.next });
    assert.deepStrictEqual(second.results.map(p => p.upid), ['UP000000010', 'UP000000011']);
    const third = await u.searchProteomesPaged({ query: 'pseudomonas', size: 2, more: second.next });
    assert.deepStrictEqual(third.results.map(p => p.upid), ['UP000000012']);
    const last = await u.searchProteomesPaged({ query: 'pseudomonas', size: 2, more: third.next });
    assert.deepStrictEqual(last.results.map(p => p.upid), ['UP000000020']);
    assert.strictEqual(last.next, '');
    await assert.rejects(() => u.searchProteomesPaged({ query: 'pseudomonas', more: 'not a place' }), /search again/);
  } finally {
    global.fetch = realFetch;
  }
});
