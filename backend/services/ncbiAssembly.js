// The genome annotation of one assembly, from NCBI's public file server (the
// copy of the INSDC assembly UniProt names for a proteome): the GFF with the
// genes' positions and strands, and the protein sequences of those genes.
// Only this one host is ever asked, with an assembly id of a fixed shape, and
// each file is checked against NCBI's own MD5 list.
const crypto = require('crypto');

const BASE = 'https://ftp.ncbi.nlm.nih.gov/genomes/all';
const USER_AGENT = 'MFF-Module-AlphaPulldown';
const ASSEMBLY_ID = /^(GC[AF])_(\d{3})(\d{3})(\d{3})\.\d{1,3}$/;
const MAX_FILE_BYTES = 80 * 1024 * 1024;
const MAX_LISTING_BYTES = 2 * 1024 * 1024;
const SOURCE = 'NCBI genome FTP (ftp.ncbi.nlm.nih.gov/genomes/all)';

// The folder that holds every version of one assembly number.
function parentUrl(assemblyId) {
  const m = ASSEMBLY_ID.exec(String(assemblyId || ''));
  if (!m) return null;
  return `${BASE}/${m[1]}/${m[2]}/${m[3]}/${m[4]}/`;
}

// The folder of exactly this version in that listing: <id>_<assembly name>.
function folderIn(listing, assemblyId) {
  const prefix = `${assemblyId}_`;
  const names = [...String(listing).matchAll(/href="([A-Za-z0-9._-]+)\/"/g)].map(m => m[1]);
  return names.find(n => n.startsWith(prefix)) || null;
}

// md5checksums.txt: "<md5>  ./<file name>".
function checksums(text) {
  const out = new Map();
  for (const line of String(text).split('\n')) {
    const m = /^([0-9a-f]{32})\s+\.\/([^/\s]+)\s*$/.exec(line);
    if (m) out.set(m[2], m[1]);
  }
  return out;
}

// The answer's bytes, no more than `maxBytes`; null for a 404.
async function get(url, maxBytes, timeoutMs = 10 * 60 * 1000) {
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const code = err.cause && err.cause.code ? ` (${err.cause.code})` : '';
    throw new Error(`NCBI could not be reached: ${err.message}${code}`);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`NCBI answered ${res.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`The annotation file is larger than the ${Math.round(maxBytes / 1024 / 1024)} MB limit.`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

// Downloads the GFF and protein files of one assembly.
// Returns { available: false, reason } when NCBI holds no annotation for it
// (that will not change by trying again), else { available: true, folderUrl,
// gff: file, proteins: file | null } with file = { name, url, data, md5,
// sha256 }. A network or server failure throws.
async function fetchAssembly(assemblyId) {
  const parent = parentUrl(assemblyId);
  if (!parent) return { available: false, reason: 'UniProt names no genome assembly for this proteome.' };
  const listing = await get(parent, MAX_LISTING_BYTES, 60000);
  const folder = listing && folderIn(listing.toString('utf8'), assemblyId);
  if (!folder) return { available: false, reason: `NCBI has no folder for the genome assembly ${assemblyId}.` };
  const folderUrl = `${parent}${folder}/`;
  const listed = await get(`${folderUrl}md5checksums.txt`, MAX_LISTING_BYTES, 60000);
  const sums = checksums(listed ? listed.toString('utf8') : '');

  async function file(suffix) {
    const name = `${folder}_${suffix}`;
    const url = `${folderUrl}${name}`;
    const data = await get(url, MAX_FILE_BYTES);
    if (!data) return null;
    const md5 = crypto.createHash('md5').update(data).digest('hex');
    if (sums.has(name) && sums.get(name) !== md5) throw new Error(`${name} does not match NCBI's checksum; try again.`);
    return { name, url, data, md5, md5Checked: sums.has(name), sha256: crypto.createHash('sha256').update(data).digest('hex') };
  }

  const gff = await file('genomic.gff.gz');
  if (!gff) return { available: false, reason: `The genome assembly ${assemblyId} has no gene annotation (no GFF file) at NCBI.` };
  return { available: true, folderUrl, gff, proteins: await file('protein.faa.gz') };
}

module.exports = { SOURCE, ASSEMBLY_ID, parentUrl, folderIn, checksums, fetchAssembly };
