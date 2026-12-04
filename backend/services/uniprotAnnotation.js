// UniProt's annotation of a proteome's entries, as the Candidates filters use
// it: a table with one row per entry (names, genes, function, keywords, GO,
// InterPro and Pfam, location, transmembrane segments, signal peptide, and the
// cross-references that tie an entry to its gene). Pure functions over the TSV.

// the fields asked of UniProt, in this order
const FIELDS = [
  'accession', 'reviewed', 'protein_name', 'gene_primary', 'gene_synonym', 'gene_oln', 'gene_orf',
  'keyword', 'go_p', 'go_c', 'go_f', 'xref_interpro_full', 'xref_pfam_full', 'protein_families',
  'cc_function', 'cc_subcellular_location', 'ft_transmem', 'ft_signal', 'xref_embl_full'
];

// The location groups of the filter: key, label, and the words that put a
// protein there (searched in UniProt's location comment, keywords and GO
// cellular component).
const LOCATIONS = [
  { key: 'cytoplasm', label: 'Cytoplasm', pattern: /\bcytoplasm\b|\bcytosol\b/i },
  { key: 'membrane', label: 'Membrane (any)', pattern: /membrane(?!-bounded)/i },
  { key: 'inner_membrane', label: 'Cell (inner) membrane', pattern: /cell inner membrane|\bcell membrane\b|plasma membrane/i },
  { key: 'outer_membrane', label: 'Outer membrane', pattern: /outer membrane(?!-bounded)/i },
  { key: 'periplasm', label: 'Periplasm', pattern: /periplasm/i },
  { key: 'secreted', label: 'Secreted or extracellular', pattern: /\bsecreted\b|extracellular (space|region)/i },
  { key: 'surface', label: 'Cell wall, surface or appendage', pattern: /cell wall|cell surface|s-layer|\bpilus\b|fimbri|flagell(um|ar)/i },
  { key: 'nucleus', label: 'Nucleus', pattern: /\bnucleus\b/i },
  { key: 'mitochondrion', label: 'Mitochondrion', pattern: /mitochondri/i },
  { key: 'plastid', label: 'Chloroplast or plastid', pattern: /chloroplast|plastid/i },
  { key: 'er_golgi', label: 'Endoplasmic reticulum or Golgi', pattern: /endoplasmic reticulum|golgi/i }
];
// groups that come from sequence features, and from having nothing at all
const FEATURE_LOCATIONS = [
  { key: 'tm', label: 'Has transmembrane helices' },
  { key: 'signal', label: 'Has a signal peptide' },
  { key: 'unknown', label: 'No location annotation' }
];
const LOCATION_CHOICES = [...LOCATIONS, ...FEATURE_LOCATIONS].map(({ key, label }) => ({ key, label }));
const LOCATION_LABELS = Object.fromEntries(LOCATION_CHOICES.map(c => [c.key, c.label]));

const MAX_FUNCTION = 1500;
const MAX_LOCATION = 300;

function withoutEvidence(text) {
  return String(text || '').replace(/\s*\{[^}]*\}/g, '');
}

// "A; B [GO:0001]; C [GO:0002]" -> [{ id, name }]
function goTerms(text) {
  const out = [];
  for (const part of String(text || '').split('; ')) {
    const m = /^(.*) \[(GO:\d+)\]$/.exec(part.trim());
    if (m) out.push({ id: m[2], name: m[1] });
  }
  return out;
}

// '"PF00001; Name; 1.";"..."' -> [{ id, name }]
function crossReferences(text) {
  return [...String(text || '').matchAll(/"([^";]+); ([^";]*)[;.]?[^"]*"/g)]
    .map(m => ({ id: m[1].trim(), name: m[2].trim().replace(/\.$/, '') }))
    .filter(x => x.id && x.id !== '-');
}

// The protein ids of the EMBL cross-references ("U00096; AAC77004.1; -; ...").
function emblProteinIds(text) {
  return [...String(text || '').matchAll(/"[A-Z0-9_]+; ([A-Z]{3}\d{5,}\.\d+);/g)].map(m => m[1]);
}

function splitList(text, separator = ';') {
  return String(text || '').split(separator).map(t => t.trim()).filter(Boolean);
}

function locationText(raw) {
  return withoutEvidence(raw)
    .replace(/SUBCELLULAR LOCATION:\s*/g, '')
    .replace(/Note=[\s\S]*?(?=(\[[^\]]+\]:)|$)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.;,])/g, '$1')
    .replace(/(\.\s*)+$/, '')
    .trim()
    .slice(0, MAX_LOCATION);
}

// Transmembrane helices (strands of a beta barrel are counted apart).
function transmembrane(text) {
  const features = String(text || '').split(/(?=TRANSMEM )/).filter(f => f.startsWith('TRANSMEM '));
  const strands = features.filter(f => /note="Beta stranded/i.test(f)).length;
  return { helices: features.length - strands, strands };
}

// One entry's record from its row (an object keyed by FIELDS names).
function describeRow(row) {
  const keywords = splitList(row.keyword);
  const go = { process: goTerms(row.go_p), component: goTerms(row.go_c), function: goTerms(row.go_f) };
  const where = locationText(row.cc_subcellular_location);
  const tm = transmembrane(row.ft_transmem);
  const signal = /^SIGNAL /.test(String(row.ft_signal || ''));
  const haystack = [where, keywords.join('; '), go.component.map(t => t.name).join('; ')].join('; ');
  const locations = LOCATIONS.filter(l => l.pattern.test(haystack)).map(l => l.key);
  if (tm.helices > 0) locations.push('tm');
  if (signal) locations.push('signal');
  if (!where && go.component.length === 0 && tm.helices === 0 && !signal && locations.length === 0) locations.push('unknown');
  return {
    accession: row.accession,
    reviewed: row.reviewed === 'reviewed',
    name: String(row.protein_name || '').replace(/\s*\(.*$/, '').slice(0, 300),
    allNames: String(row.protein_name || '').slice(0, 600),
    gene: String(row.gene_primary || '').split(/[;\s]/)[0],
    synonyms: splitList(String(row.gene_synonym || '').replace(/;/g, ' '), /\s+/),
    locusTags: [...splitList(row.gene_oln, /[\s;]+/), ...splitList(row.gene_orf, /[\s;]+/)],
    keywords,
    go,
    interpro: crossReferences(row.xref_interpro_full),
    pfam: crossReferences(row.xref_pfam_full),
    families: String(row.protein_families || '').slice(0, 400),
    functionText: withoutEvidence(row.cc_function).replace(/FUNCTION:\s*/g, '').replace(/\s+/g, ' ').replace(/\s+([.;,])/g, '$1').replace(/\.{2,}/g, '.').replace(/\.;/g, '.').trim().slice(0, MAX_FUNCTION),
    location: where,
    locations,
    helices: tm.helices,
    strands: tm.strands,
    signal,
    proteinIds: emblProteinIds(row.xref_embl_full)
  };
}

// The TSV as UniProt answers it (a header line, then one line per entry; the
// columns are in the order asked) -> Map(accession -> record).
function parseTable(text) {
  const out = new Map();
  const lines = String(text || '').split('\n');
  for (let i = 1; i < lines.length; i += 1) {
    if (!lines[i]) continue;
    const cells = lines[i].replace(/\r$/, '').split('\t');
    const row = Object.fromEntries(FIELDS.map((field, n) => [field, cells[n] || '']));
    if (row.accession) out.set(row.accession, describeRow(row));
  }
  return out;
}

module.exports = {
  FIELDS, LOCATION_CHOICES, LOCATION_LABELS,
  goTerms, crossReferences, emblProteinIds, locationText, transmembrane, describeRow, parseTable
};
