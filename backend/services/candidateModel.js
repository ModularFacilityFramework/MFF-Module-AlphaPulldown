// One proteome of the library as the candidate filters see it: its proteins
// (the FASTA), their annotation and their genes. Built from the library's files
// and kept in memory for the last few proteomes.
const store = require('./libraryStore');
const library = require('./libraryService');
const annotationStore = require('./annotationStore');
const { parseGff, proteinsBySequence, mapProteins } = require('./genomeAnnotation');
const { parseTable } = require('./uniprotAnnotation');
const { findBestMatches } = require('./sequenceMatch');
const { splitOfEntries } = require('./proteinSets');

const MAX_CACHED = 2;
const cache = new Map(); // key -> promise of a model

async function build(libraryDir, version, record) {
  const entries = await store.loadIndex(libraryDir, version);
  let annotation = new Map();
  let genome = null;
  let genesOf = new Map();
  let placement = null;
  if (record && record.uniprot && record.uniprot.status === 'ok') {
    annotation = parseTable(await annotationStore.readText(libraryDir, version, record.uniprot.files.table));
  }
  if (record && record.genome && record.genome.status === 'ok') {
    genome = parseGff(await annotationStore.readText(libraryDir, version, record.genome.files.gff));
    const bySequence = record.genome.files.proteins
      ? proteinsBySequence(await annotationStore.readText(libraryDir, version, record.genome.files.proteins))
      : null;
    const mapped = mapProteins(entries.map(e => {
      const a = annotation.get(e.accession);
      return { accession: e.accession, sequence: e.sequence, proteinIds: a ? a.proteinIds : [], locusTags: a ? a.locusTags : [] };
    }), genome, bySequence);
    genesOf = mapped.genesOf;
    placement = mapped.counts;
    if (genome.genes.length === 0) genome = null;
  }
  return { entries, annotation, genome, genesOf, placement, record, split: splitOfEntries(entries) };
}

// row: a library proteome row.
async function loadModel(libraryDir, row) {
  const version = library.versionOf(row);
  const record = await annotationStore.readRecord(libraryDir, version);
  const key = [libraryDir, row.id, row.sha256, record ? record.fetchedAt : ''].join('|');
  if (!cache.has(key)) {
    cache.set(key, build(libraryDir, version, record).catch(err => {
      cache.delete(key);
      throw err;
    }));
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}

// Which protein of this proteome each chain of the bait is: by its UniProt
// accession, else by what the genome check matched, else by its sequence.
function baitAnchors(model, chains) {
  const byAccession = new Map(model.entries.map(e => [e.accession, e]));
  return chains.map(chain => {
    let accession = null;
    let basis = null;
    const matched = chain.validation && chain.validation.match && chain.validation.match.accession;
    if (chain.accession && byAccession.has(chain.accession)) [accession, basis] = [chain.accession, 'accession'];
    else if (matched && byAccession.has(matched)) [accession, basis] = [matched, 'genome check'];
    else {
      const [best] = findBestMatches(chain.sequence, model.entries, { top: 1 });
      if (best) [accession, basis] = [best.record.accession, `sequence (${best.comparison.status})`];
    }
    const entry = accession ? byAccession.get(accession) : null;
    const a = accession ? model.annotation.get(accession) : null;
    const rank = accession ? (model.genesOf.get(accession) || [])[0] : undefined;
    const gene = rank === undefined ? null : model.genome.genes[rank];
    return {
      chain: chain.label,
      accession,
      basis,
      reviewed: entry ? entry.reviewed : null,
      gene: (a && a.gene) || (entry && entry.gene) || (gene && gene.name) || '',
      locusTag: gene ? gene.locusTag : '',
      name: (a && a.name) || (entry && entry.description) || '',
      placed: !!gene,
      position: gene ? { replicon: gene.replicon, start: gene.start, end: gene.end, strand: gene.strand } : null
    };
  });
}

module.exports = { loadModel, baitAnchors };
