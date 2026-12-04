// Where each protein of a proteome sits on the genome. Reads NCBI's GFF (genes
// with positions and strands) and protein FASTA, and ties every proteome entry
// to its gene(s). Pure functions: text in, plain data out.
const { parseFasta } = require('./fastaTools');

const MAX_GENES = 150000;
const GENE_TYPES = new Set(['gene', 'pseudogene']);

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch (err) {
    return value;
  }
}

function attributes(text) {
  const out = {};
  for (const part of text.split(';')) {
    const at = part.indexOf('=');
    if (at > 0) out[part.slice(0, at)] = decode(part.slice(at + 1));
  }
  return out;
}

function short(value, max = 200) {
  return String(value || '').slice(0, max);
}

// GFF3 -> { replicons: [{ id, length, circular, genes: [index...] }], genes }.
// A gene is { replicon, start, end, strand, locusTag, name, pseudo, product,
// proteinIds, accessions }. Genes are kept in genome order on each replicon.
function parseGff(text) {
  const regions = new Map(); // replicon id -> { length, circular, description }
  const byId = new Map(); // feature ID of a gene -> gene
  const parentOf = new Map(); // feature ID -> its parent's ID
  const genes = [];
  const coding = [];

  let from = 0;
  while (from < text.length) {
    let to = text.indexOf('\n', from);
    if (to < 0) to = text.length;
    const line = text.slice(from, to);
    from = to + 1;
    if (line.startsWith('##FASTA')) break;
    if (line.startsWith('##sequence-region')) {
      const [, id, , end] = line.trim().split(/\s+/);
      if (id && !regions.has(id)) regions.set(id, { length: Number(end) || 0, circular: false });
      continue;
    }
    if (!line || line[0] === '#') continue;
    const cols = line.replace(/\r$/, '').split('\t');
    if (cols.length < 9) continue;
    const [seqid, , type, startText, endText, , strand, , attrText] = cols;
    const start = Number(startText);
    const end = Number(endText);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const a = attributes(attrText);
    if (type === 'region') {
      const known = regions.get(seqid) || { length: 0, circular: false };
      if (start === 1) known.length = Math.max(known.length, end);
      if (a.Is_circular === 'true') known.circular = true;
      regions.set(seqid, known);
      continue;
    }
    if (a.ID && a.Parent) parentOf.set(a.ID, a.Parent);
    if (GENE_TYPES.has(type)) {
      const seen = a.ID ? byId.get(a.ID) : null;
      if (seen && seen.replicon === seqid) {
        // a gene written in pieces (across the origin, or trans-spliced)
        seen.start = Math.min(seen.start, start);
        seen.end = Math.max(seen.end, end);
        continue;
      }
      if (genes.length >= MAX_GENES) throw new Error('This genome has more genes than this module handles.');
      const gene = {
        replicon: seqid,
        start,
        end,
        strand: strand === '-' ? '-' : '+',
        locusTag: short(a.locus_tag, 60),
        name: short(a.gene || a.Name, 60),
        pseudo: type === 'pseudogene' || a.pseudo === 'true' || a.gene_biotype === 'pseudogene',
        product: '',
        proteinIds: [],
        accessions: []
      };
      genes.push(gene);
      if (a.ID) byId.set(a.ID, gene);
      continue;
    }
    if (type === 'CDS' || /RNA$/.test(type)) coding.push({ type, a, seqid, start, end, strand });
  }

  function geneOf(id) {
    let current = id;
    for (let depth = 0; depth < 5 && current; depth += 1) {
      if (byId.has(current)) return byId.get(current);
      current = parentOf.get(current);
    }
    return null;
  }

  for (const { type, a } of coding) {
    const gene = geneOf(String(a.Parent || '').split(',')[0]);
    if (!gene) continue;
    if (a.product && !gene.product) gene.product = short(a.product);
    if (type !== 'CDS') continue;
    if (a.protein_id && !gene.proteinIds.includes(a.protein_id)) gene.proteinIds.push(short(a.protein_id, 40));
    for (const m of String(a.Dbxref || '').matchAll(/UniProtKB\/[A-Za-z-]+:([A-Z0-9-]+)/g)) {
      if (!gene.accessions.includes(m[1])) gene.accessions.push(m[1]);
    }
  }

  const order = new Map();
  genes.forEach(gene => {
    if (!order.has(gene.replicon)) order.set(gene.replicon, []);
    order.get(gene.replicon).push(gene);
  });
  const sorted = [];
  const replicons = [];
  for (const [id, list] of order) {
    list.sort((x, y) => x.start - y.start || x.end - y.end);
    const region = regions.get(id) || { length: 0, circular: false };
    const indexes = list.map(gene => {
      gene.repliconIndex = replicons.length;
      gene.rank = sorted.length;
      sorted.push(gene);
      return gene.rank;
    });
    replicons.push({ id, length: region.length || list[list.length - 1].end, circular: region.circular, genes: indexes });
  }
  return { replicons, genes: sorted };
}

// Protein FASTA -> sequence -> [protein ids].
function proteinsBySequence(text) {
  const out = new Map();
  for (const record of parseFasta(text)) {
    const id = String(record.header).split(/\s+/)[0];
    if (!out.has(record.sequence)) out.set(record.sequence, []);
    out.get(record.sequence).push(id);
  }
  return out;
}

function push(map, key, value) {
  if (!key) return;
  const k = String(key);
  if (!map.has(k)) map.set(k, []);
  map.get(k).push(value);
}

const MATCH_METHODS = ['proteinId', 'accession', 'locusTag', 'sequence'];

// Ties proteome entries to genes. `entries`: [{ accession, sequence,
// proteinIds?, locusTags? }] (the last two from UniProt's cross-references).
// The first way that finds anything wins: the genome's protein id, the UniProt
// accession written in the GFF, the locus tag, and last the identical
// sequence. Returns { genesOf: Map(accession -> [gene ranks]), counts }.
function mapProteins(entries, genome, bySequence) {
  const byProteinId = new Map();
  const byAccession = new Map();
  const byLocus = new Map();
  for (const gene of genome.genes) {
    gene.proteinIds.forEach(id => push(byProteinId, id, gene.rank));
    gene.accessions.forEach(id => push(byAccession, id, gene.rank));
    push(byLocus, gene.locusTag.toUpperCase(), gene.rank);
  }
  const find = (map, keys) => {
    const found = new Set();
    for (const key of keys || []) (map.get(key) || []).forEach(rank => found.add(rank));
    return [...found].sort((a, b) => a - b);
  };
  const genesOf = new Map();
  const counts = { proteinId: 0, accession: 0, locusTag: 0, sequence: 0, unplaced: 0 };
  for (const entry of entries) {
    const tries = {
      proteinId: () => find(byProteinId, entry.proteinIds),
      accession: () => find(byAccession, [entry.accession]),
      locusTag: () => find(byLocus, (entry.locusTags || []).map(t => t.toUpperCase())),
      sequence: () => find(byProteinId, bySequence ? bySequence.get(entry.sequence) : [])
    };
    let ranks = [];
    let how = null;
    for (const method of MATCH_METHODS) {
      ranks = tries[method]();
      if (ranks.length) { how = method; break; }
    }
    if (how) {
      counts[how] += 1;
      genesOf.set(entry.accession, ranks);
    } else {
      counts.unplaced += 1;
    }
  }
  return { genesOf, counts };
}

module.exports = { parseGff, proteinsBySequence, mapProteins };
