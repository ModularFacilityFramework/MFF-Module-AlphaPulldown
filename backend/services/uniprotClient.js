// Thin client for UniProt's public REST API (https://rest.uniprot.org),
// called from this module's backend with Node's built-in fetch. Response
// shapes were checked against the live API: search results carry
// primaryAccession, uniProtkbId, genes[].geneName.value,
// proteinDescription.recommendedName.fullName.value (or submissionNames for
// unreviewed entries), organism.scientificName and sequence.length;
// proteome search results carry id, taxonomy.{scientificName,taxonId} and
// proteinCount.
const fsp = require('fs').promises;
const fs = require('fs');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const crypto = require('crypto');

const BASE = 'https://rest.uniprot.org';
const USER_AGENT = 'MFF-Module-AlphaPulldown';
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
const ACCESSIONS_PER_REQUEST = 100;

const UPID = /^UP\d{9}$/;
const ACCESSION = /^[A-Z][0-9][A-Z0-9]{3}[0-9]([A-Z][A-Z0-9]{2}[0-9])?(-\d+)?$/i;

async function request(url, { timeoutMs = 20000 } = {}) {
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const code = err.cause && err.cause.code ? ` (${err.cause.code})` : '';
    throw new Error(`${err.message}${code}`);
  }
  if (!res.ok) throw new Error(`UniProt answered ${res.status}`);
  return res;
}

function buildProteinQuery({ query, organism, reviewedOnly, unreviewedOnly = false }) {
  const parts = [`(${query})`];
  if (organism) {
    parts.push(/^\d+$/.test(organism) ? `(organism_id:${organism})` : `(organism_name:"${organism.replace(/"/g, '')}")`);
  }
  if (reviewedOnly) parts.push('(reviewed:true)');
  else if (unreviewedOnly) parts.push('(reviewed:false)');
  return parts.join(' AND ');
}

function toProteinResult(r) {
  const description = r.proteinDescription || {};
  const name = (description.recommendedName && description.recommendedName.fullName && description.recommendedName.fullName.value)
    || (description.submissionNames && description.submissionNames[0] && description.submissionNames[0].fullName.value)
    || '';
  return {
    accession: r.primaryAccession,
    entry: r.uniProtkbId,
    gene: (r.genes && r.genes[0] && r.genes[0].geneName && r.genes[0].geneName.value) || '',
    name,
    organism: (r.organism && r.organism.scientificName) || '',
    length: (r.sequence && r.sequence.length) || null,
    reviewed: /reviewed \(Swiss-Prot\)/.test(r.entryType || '')
  };
}

async function proteinPage({ query, organism, reviewedOnly, unreviewedOnly, size }) {
  const params = new URLSearchParams({
    query: buildProteinQuery({ query, organism, reviewedOnly, unreviewedOnly }),
    format: 'json',
    size: String(size),
    fields: 'accession,id,gene_names,protein_name,organism_name,length'
  });
  const res = await request(`${BASE}/uniprotkb/search?${params}`);
  const body = await res.json();
  const total = res.headers.get('x-total-results');
  const results = (body.results || []).map(toProteinResult);
  return { results, total: total === null ? results.length : Number(total) };
}

async function searchProteins({ query, organism = '', reviewedOnly = true, size = 25 }) {
  return (await proteinPage({ query, organism, reviewedOnly, size })).results;
}

// Reviewed and unreviewed matches together, the reviewed ones first: each kind
// is asked for separately, so a few curated entries are never buried under (or
// missing for) the many automatic ones. `totals` counts all matches of each.
async function searchProteinsBoth({ query, organism = '', size = 25 }) {
  const [reviewed, unreviewed] = await Promise.all([
    proteinPage({ query, organism, reviewedOnly: true, size }),
    proteinPage({ query, organism, unreviewedOnly: true, size })
  ]);
  return {
    results: [...reviewed.results, ...unreviewed.results],
    totals: { reviewed: reviewed.total, unreviewed: unreviewed.total }
  };
}

// What the person typed, as UniProt's proteome query: a proteome id (UP...),
// a taxon id (digits) or words of an organism name.
function proteomeSearchQuery(text) {
  const q = String(text || '').trim().replace(/"/g, '');
  if (UPID.test(q.toUpperCase())) return `upid:${q.toUpperCase()}`;
  if (/^\d+$/.test(q)) return `taxonomy_id:${q}`;
  return q;
}

// Words of an organism name must all be there (UniProt otherwise finds any of
// them: "pseudomonas aeruginosa" matches 16,000 proteomes, shown in no useful order).
function proteomeWordsQuery(q) {
  const words = q.split(/\s+/).map(w => w.replace(/[^\p{L}\p{N}_-]/gu, '')).filter(w => w.length > 1);
  return words.length > 1 ? words.join(' AND ') : (words[0] || q);
}

async function proteomeBatch(query, size, cursor) {
  const params = new URLSearchParams({ query, format: 'json', size: String(size) });
  if (cursor) params.set('cursor', cursor);
  const res = await request(`${BASE}/proteomes/search?${params}`);
  const body = await res.json();
  const total = Number(res.headers.get('x-total-results'));
  const link = /<[^>]*[?&]cursor=([^&>]+)[^>]*>;\s*rel="next"/.exec(res.headers.get('link') || '');
  return {
    records: (body.results || []).map(describeProteomeRecord),
    total: Number.isFinite(total) ? total : (body.results || []).length,
    next: link ? decodeURIComponent(link[1]) : ''
  };
}

async function proteomePage(query, size) {
  return (await proteomeBatch(query, size, '')).records;
}

const REFERENCE_CAP = 2000;
const PROTEOME_KINDS = ['REFERENCE', 'NON_REFERENCE', 'EXCLUDED'];
const kindQuery = (base, kind) => `${base} AND proteome_type:${kind}`;

// Every match of a name, in pages: the reference proteomes first (all of them
// in the first answer, there are few), then the other proteomes, the excluded
// ones last, `size` at a time. `more` is what the last answer's `next` said
// ('' for the first page). A search for an id or taxon is one question.
// Answers { results, total, referenceTotal, next }; `next` is '' at the end.
async function searchProteomesPaged({ query, size = 200, more = '' }) {
  const q = proteomeSearchQuery(query);
  if (/^(upid|taxonomy_id):/.test(q)) {
    const one = await proteomeBatch(q, size, '');
    return { results: one.records, total: one.total, referenceTotal: one.records.filter(r => r.isReference).length, next: '' };
  }
  const base = `(${proteomeWordsQuery(q)})`;
  if (!more) {
    const [references, nonReference, excluded] = await Promise.all([
      (async () => {
        const out = [];
        let cursor = '';
        do {
          const batch = await proteomeBatch(kindQuery(base, 'REFERENCE'), 500, cursor);
          out.push(...batch.records);
          cursor = batch.next;
        } while (cursor && out.length < REFERENCE_CAP);
        return out;
      })(),
      proteomeBatch(kindQuery(base, 'NON_REFERENCE'), 1, ''),
      proteomeBatch(kindQuery(base, 'EXCLUDED'), 1, '')
    ]);
    const counts = [references.length, nonReference.total, excluded.total];
    const total = counts[0] + counts[1] + counts[2];
    return { results: references, total, referenceTotal: counts[0], next: total > counts[0] ? encodeToken({ kind: 1, cursor: '', counts }) : '' };
  }
  const token = decodeToken(more);
  const batch = await proteomeBatch(kindQuery(base, PROTEOME_KINDS[token.kind]), size, token.cursor);
  let next = null;
  if (batch.next) next = { ...token, cursor: batch.next };
  else if (token.kind === 1 && token.counts[2] > 0) next = { ...token, kind: 2, cursor: '' };
  const total = token.counts[0] + token.counts[1] + token.counts[2];
  return { results: batch.records, total, referenceTotal: token.counts[0], next: next ? encodeToken(next) : '' };
}

function encodeToken(token) {
  return Buffer.from(JSON.stringify(token)).toString('base64url');
}

function decodeToken(text) {
  try {
    const t = JSON.parse(Buffer.from(String(text), 'base64url').toString('utf8'));
    if (t && Number.isInteger(t.kind) && t.kind >= 1 && t.kind <= 2 && typeof t.cursor === 'string'
      && Array.isArray(t.counts) && t.counts.length === 3 && t.counts.every(Number.isFinite)) return t;
  } catch (err) { /* falls through */ }
  throw new Error('The rest of the list could not be found; search again');
}

// The first proteomes of a name: the reference ones first, then the others,
// the excluded ones last, at most `size` * 2 (the Bait tab's short list).
async function searchProteomes({ query, size = 25 }) {
  const q = proteomeSearchQuery(query);
  if (/^(upid|taxonomy_id):/.test(q)) return proteomePage(q, size);
  const base = `(${proteomeWordsQuery(q)})`;
  const [references, others] = await Promise.all([
    proteomePage(kindQuery(base, 'REFERENCE'), size),
    proteomePage(`${base} AND NOT proteome_type:REFERENCE`, size)
  ]);
  const rest = others.filter(p => !references.some(r => r.upid === p.upid));
  return [...references, ...rest.filter(p => !p.excluded), ...rest.filter(p => p.excluded)].slice(0, size * 2);
}

// Returns the FASTA text for the given accessions (UniProt silently omits
// ones it does not know, so callers compare what came back).
async function fetchFasta(accessions) {
  let text = '';
  for (let i = 0; i < accessions.length; i += ACCESSIONS_PER_REQUEST) {
    const chunk = accessions.slice(i, i + ACCESSIONS_PER_REQUEST);
    const res = await request(`${BASE}/uniprotkb/accessions?accessions=${chunk.join(',')}&format=fasta`);
    text += await res.text();
  }
  return text;
}

// One UniProtKB entry, with what the Bait tab records about it: the
// sequence, organism, the proteomes it belongs to, a signal peptide range
// (so the user can remove it), and the UniProt release the answer came from.
// An isoform accession (P04637-2) keeps its own sequence, read from FASTA.
async function fetchEntry(accession) {
  const wanted = String(accession || '').trim().toUpperCase();
  if (!ACCESSION.test(wanted)) throw new Error(`${accession} is not a UniProt accession`);
  const isoform = /-\d+$/.test(wanted);
  const res = await request(`${BASE}/uniprotkb/${wanted}.json`);
  const entry = await res.json();
  let sequence = (entry.sequence && entry.sequence.value) || '';
  // A retired (inactive) entry is answered with 200 and no sequence.
  if (!sequence && !isoform) {
    const reason = entry.inactiveReason && entry.inactiveReason.inactiveReasonType ? ` (${String(entry.inactiveReason.inactiveReasonType).toLowerCase()})` : '';
    throw new Error(`${wanted} is no longer an active UniProt entry${reason}`);
  }
  if (isoform) {
    const fasta = await (await request(`${BASE}/uniprotkb/${wanted}.fasta`)).text();
    sequence = fasta.split(/\r?\n/).filter(line => line && !line.startsWith('>')).join('').toUpperCase();
  }
  const description = entry.proteinDescription || {};
  const name = (description.recommendedName && description.recommendedName.fullName && description.recommendedName.fullName.value)
    || (description.submissionNames && description.submissionNames[0] && description.submissionNames[0].fullName.value)
    || '';
  const audit = entry.entryAudit || {};
  const signal = isoform ? null : (entry.features || []).find(f => f.type === 'Signal' && f.location && f.location.start && f.location.end);
  return {
    accession: wanted,
    entry: entry.uniProtkbId || '',
    reviewed: /reviewed \(Swiss-Prot\)/.test(entry.entryType || ''),
    isoform,
    name,
    gene: (entry.genes && entry.genes[0] && entry.genes[0].geneName && entry.genes[0].geneName.value) || '',
    organism: (entry.organism && entry.organism.scientificName) || '',
    taxId: (entry.organism && entry.organism.taxonId) || null,
    sequence,
    length: sequence.length,
    md5: (entry.sequence && entry.sequence.md5) || '',
    entryVersion: audit.entryVersion || null,
    sequenceVersion: audit.sequenceVersion || null,
    lastSequenceUpdate: audit.lastSequenceUpdateDate || '',
    proteomes: (entry.uniProtKBCrossReferences || [])
      .filter(ref => ref.database === 'Proteomes')
      .map(ref => ({ upid: ref.id, component: ((ref.properties || []).find(p => p.key === 'Component') || {}).value || '' })),
    signalPeptide: signal ? { start: signal.location.start.value, end: signal.location.end.value } : null,
    release: res.headers.get('x-uniprot-release') || '',
    releaseDate: res.headers.get('x-uniprot-release-date') || ''
  };
}

function proteomeQuery(upid, reviewedOnly) {
  return `(proteome:${upid})${reviewedOnly ? ' AND (reviewed:true)' : ''}`;
}

// Where a proteome's sequences are: UniProtKB for most, but a proteome that is
// not a reference one has no UniProtKB entries at all and lives only in
// UniParc (sequences with UPI ids, no gene names or annotation).
function sourceOf(database, upid, reviewedOnly) {
  return database === 'uniparc'
    ? { endpoint: 'uniparc', query: `upid:${upid}` }
    : { endpoint: 'uniprotkb', query: proteomeQuery(upid, reviewedOnly) };
}

// Which UniProt release is live and how many entries the proteome has in it,
// without downloading it: the headers of a one-entry search say so. Lets the
// library skip a download it already holds.
async function peekRelease({ upid, reviewedOnly, isoforms = false, database = 'uniprotkb' }) {
  const source = sourceOf(database, upid, reviewedOnly);
  const params = new URLSearchParams({ query: source.query, format: 'fasta', size: '1' });
  if (isoforms && database !== 'uniparc') params.set('includeIsoform', 'true');
  const res = await request(`${BASE}/${source.endpoint}/search?${params}`);
  await res.arrayBuffer();
  return {
    release: res.headers.get('x-uniprot-release') || '',
    releaseDate: res.headers.get('x-uniprot-release-date') || '',
    total: Number(res.headers.get('x-total-results')) || 0
  };
}

// UniProt's release now, from the headers of a one-entry search.
async function currentRelease() {
  const res = await request(`${BASE}/uniprotkb/search?query=accession:P0AEX9&fields=accession&format=list&size=1`, { timeoutMs: 5000 });
  await res.arrayBuffer();
  const release = res.headers.get('x-uniprot-release') || '';
  return /^\d{4}_\d{2}$/.test(release) ? release : '';
}

// A UniProt proteome record as this module keeps it: what the search shows
// and the ID card holds. Pure, so it is tested against recorded answers.
function describeProteomeRecord(p) {
  const tax = p.taxonomy || {};
  const report = p.proteomeCompletenessReport || {};
  const busco = report.buscoReport;
  const cpd = report.cpdReport;
  const stats = p.proteomeStatistics || {};
  const assembly = p.genomeAssembly;
  const type = p.proteomeType || '';
  const redundantTo = p.redundantTo || '';
  // UniProt keeps no protein entries (UniProtKB) for it, only UniParc sequences.
  const uniparcOnly = stats.reviewedProteinCount === 0 && stats.unreviewedProteinCount === 0 && (p.proteinCount || 0) > 0;
  const exclusionReasons = Array.isArray(p.exclusionReasons) ? p.exclusionReasons : [];
  return {
    upid: p.id,
    organism: tax.scientificName || '',
    commonName: tax.commonName || '',
    taxId: tax.taxonId || null,
    mnemonic: tax.mnemonic || '',
    strain: p.strain || '',
    proteomeType: type,
    isReference: /^reference/i.test(type),
    redundantTo,
    exclusionReasons,
    redundant: /redundant/i.test(type) || !!redundantTo,
    excluded: /exclu/i.test(type) || exclusionReasons.length > 0,
    modified: p.modified || '',
    description: p.description || '',
    superkingdom: p.superkingdom || '',
    lineage: (Array.isArray(p.taxonLineage) ? p.taxonLineage : [])
      .map(t => ({ name: t.scientificName || '', rank: t.rank || '', taxId: t.taxonId || null, hidden: !!t.hidden }))
      .filter(t => t.name),
    genomeAssembly: assembly
      ? { id: assembly.assemblyId || '', level: assembly.level || '', source: assembly.source || '', url: assembly.genomeAssemblyUrl || '' }
      : null,
    components: (Array.isArray(p.components) ? p.components : []).map(c => ({
      name: c.name || '', description: c.description || '', proteinCount: c.proteinCount || 0
    })),
    geneCount: p.geneCount || 0,
    proteinCount: p.proteinCount || 0,
    reviewedCount: stats.reviewedProteinCount === undefined ? null : stats.reviewedProteinCount,
    // sequences no curator has seen count as unreviewed, UniParc-only ones too
    unreviewedCount: stats.unreviewedProteinCount === undefined ? null : (uniparcOnly ? p.proteinCount : stats.unreviewedProteinCount),
    isoformCount: stats.isoformProteinCount === undefined ? null : stats.isoformProteinCount,
    uniparcOnly,
    annotationScore: p.annotationScore === undefined ? null : p.annotationScore,
    busco: busco
      ? {
        complete: busco.complete, single: busco.completeSingle, duplicated: busco.completeDuplicated,
        fragmented: busco.fragmented, missing: busco.missing, total: busco.total, score: busco.score,
        lineage: String(busco.lineageDb || '').replace(/\s*\(.*\)\s*$/, '')
      }
      : null,
    cpd: cpd ? { status: cpd.status || '', proteomes: cpd.proteomeCount || 0, confidence: cpd.confidence } : null,
    citations: (Array.isArray(p.citations) ? p.citations : []).slice(0, 5).map(c => ({
      id: c.id || '', title: c.title || '', authors: (c.authors || []).slice(0, 3), journal: c.journal || '', year: c.publicationDate || '',
      doi: ((c.citationCrossReferences || []).find(r => r.database === 'DOI') || {}).id || ''
    }))
  };
}

async function proteomeInfo(upid) {
  const res = await request(`${BASE}/proteomes/${upid}?format=json`);
  return describeProteomeRecord(await res.json());
}

// Counts that UniProt itself computes for a proteome's entries, without
// downloading them: protein existence level, annotation score and how many are
// named "uncharacterized".
async function proteomeFacets(upid) {
  const params = new URLSearchParams({ query: `proteome:${upid}`, size: '0', facets: 'existence,annotation_score' });
  const body = await (await request(`${BASE}/uniprotkb/search?${params}`)).json();
  const out = { existence: {}, annotationScore: {}, uncharacterized: null };
  const EXISTENCE = { 1: 'protein', 2: 'transcript', 3: 'homology', 4: 'predicted', 5: 'uncertain' };
  for (const facet of body.facets || []) {
    for (const v of facet.values || []) {
      if (facet.name === 'existence' && EXISTENCE[v.value]) out.existence[EXISTENCE[v.value]] = v.count;
      if (facet.name === 'annotation_score') out.annotationScore[v.value] = v.count;
    }
  }
  const named = new URLSearchParams({ query: `(proteome:${upid}) AND (protein_name:uncharacterized)`, format: 'list', size: '1' });
  const res = await request(`${BASE}/uniprotkb/search?${named}`);
  await res.arrayBuffer();
  const total = res.headers.get('x-total-results');
  if (total !== null) out.uncharacterized = Number(total);
  return out;
}

// Streams a whole proteome's FASTA to destPath (via destPath.part, renamed
// on success) and returns what the library records about the download: the
// UniProt release the server answered with, the SHA-256 of the bytes, the
// number of entries and the size. onBytes(n) reports progress. Refuses
// downloads over MAX_DOWNLOAD_BYTES and empty results.
async function downloadProteome({ upid, reviewedOnly, isoforms = false, database = 'uniprotkb', destPath, onBytes, onEntries = () => {} }) {
  const source = sourceOf(database, upid, reviewedOnly);
  const res = await request(`${BASE}/${source.endpoint}/stream?query=${encodeURIComponent(source.query)}&format=fasta${isoforms && database !== 'uniparc' ? '&includeIsoform=true' : ''}`, { timeoutMs: 15 * 60 * 1000 });
  const tmp = `${destPath}.part`;
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  let entries = 0;
  let lineStart = true;
  const counter = new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_DOWNLOAD_BYTES) return callback(new Error('Download is larger than the 300 MB limit'));
      hash.update(chunk);
      for (let i = 0; i < chunk.length; i += 1) {
        if (lineStart && chunk[i] === 62) entries += 1;
        lineStart = chunk[i] === 10;
      }
      onBytes(bytes);
      onEntries(entries);
      return callback(null, chunk);
    }
  });
  try {
    await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(tmp));
    if (bytes === 0) throw new Error('UniProt returned no sequences for this proteome');
    await fsp.rename(tmp, destPath);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
  return {
    release: res.headers.get('x-uniprot-release') || '',
    releaseDate: res.headers.get('x-uniprot-release-date') || '',
    sha256: hash.digest('hex'),
    entries,
    bytes
  };
}

// UniProt's table of a proteome's entries (existence level, annotation score,
// keywords, GO terms), streamed line by line to onLine. Returns the release
// the answer came from so the caller can tell it matches the FASTA's.
async function streamProteomeTable({ upid, isoforms = false, onLine }) {
  const fields = 'accession,reviewed,protein_name,protein_existence,annotation_score,keyword,go_p,go_c,go_f';
  const res = await request(
    `${BASE}/uniprotkb/stream?query=${encodeURIComponent(proteomeQuery(upid, false))}&format=tsv&fields=${fields}${isoforms ? '&includeIsoform=true' : ''}`,
    { timeoutMs: 15 * 60 * 1000 }
  );
  let rest = '';
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split('\n');
    rest = lines.pop();
    for (const line of lines) onLine(line.replace(/\r$/, ''));
  }
  rest += decoder.decode();
  if (rest) onLine(rest);
  return { release: res.headers.get('x-uniprot-release') || '' };
}

// The whole table of a proteome with the given fields, as one TSV text, and
// the release it came from.
async function proteomeTable({ upid, isoforms = false, fields, maxBytes = MAX_DOWNLOAD_BYTES }) {
  const res = await request(
    `${BASE}/uniprotkb/stream?query=${encodeURIComponent(proteomeQuery(upid, false))}&format=tsv&fields=${fields.join(',')}${isoforms ? '&includeIsoform=true' : ''}`,
    { timeoutMs: 15 * 60 * 1000 }
  );
  const chunks = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error('UniProt\'s annotation table is larger than this module takes.');
    chunks.push(Buffer.from(chunk));
  }
  return { text: Buffer.concat(chunks).toString('utf8'), release: res.headers.get('x-uniprot-release') || '' };
}

module.exports = {
  proteomeTable,
  UPID,
  ACCESSION,
  searchProteins,
  searchProteinsBoth,
  searchProteomes,
  searchProteomesPaged,
  fetchFasta,
  fetchEntry,
  peekRelease,
  currentRelease,
  proteomeSearchQuery,
  describeProteomeRecord,
  proteomeInfo,
  proteomeFacets,
  downloadProteome,
  streamProteomeTable
};
