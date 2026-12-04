// The annotation kept in the shared library beside a proteome, in its release
// folder:
//   genome.gff.gz              NCBI's GFF of the genome assembly UniProt names
//   genome_proteins.faa.gz     the protein sequences of those genes
//   uniprot_annotation.tsv.gz  UniProt's annotation of the entries
//   annotation.json            what was taken, from where and when, with
//                              checksums; written last, so it means complete
// A proteome kept only in UniParc has no UniProt table; an assembly without a
// gene annotation has no genome files. Both are recorded as such.
const crypto = require('crypto');
const fsp = require('fs').promises;
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const ncbi = require('./ncbiAssembly');
const uniprot = require('./uniprotClient');
const uniprotAnnotation = require('./uniprotAnnotation');
const store = require('./libraryStore');
const paths = require('./libraryPaths');
const guarded = require('./workspaceFiles');
const manifest = require('../../module.manifest.json');
const { httpError } = require('./httpError');

const gunzip = promisify(zlib.gunzip);
const gzip = promisify(zlib.gzip);

const ANNOTATION_META = 'annotation.json';
const GFF_FILE = 'genome.gff.gz';
const PROTEIN_FILE = 'genome_proteins.faa.gz';
const TABLE_FILE = 'uniprot_annotation.tsv.gz';
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_TEXT_BYTES = 450 * 1024 * 1024;
const MAX_RUNNING = 3;

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function releaseFolder(libraryDir, version) {
  return paths.proteomeDir(libraryDir, version);
}

// annotation.json of a version, or null when nothing has been fetched.
async function readRecord(libraryDir, version) {
  const record = await store.readJson(libraryDir, path.join(releaseFolder(libraryDir, version), ANNOTATION_META));
  return record && record.schema === 1 ? record : null;
}

// One of the kept files, unpacked. A file that is not the one annotation.json
// describes is refused.
async function readText(libraryDir, version, file) {
  const data = await guarded.readFile(libraryDir, path.join(releaseFolder(libraryDir, version), file.name), null, { maxBytes: MAX_FILE_BYTES });
  if (file.sha256 && sha256(data) !== file.sha256) throw httpError(409, `The library file ${file.name} no longer matches its record. Remove the proteome and download it again.`);
  return (await gunzip(data, { maxOutputLength: MAX_TEXT_BYTES })).toString('utf8');
}

// genomeAssembly and where the sequences came from, as the proteome's own
// metadata says; older downloads did not record them, so UniProt is asked.
async function proteomeFacts(libraryDir, version) {
  const meta = await store.readProteomeMetadata(libraryDir, version);
  let assembly = meta && meta.genomeAssembly;
  let database = meta && meta.uniprot && meta.uniprot.database;
  if (!assembly || !assembly.id || !database) {
    const card = await uniprot.proteomeInfo(version.upid);
    assembly = assembly && assembly.id ? assembly : card.genomeAssembly;
    database = database || (card.uniparcOnly ? 'uniparc' : 'uniprotkb');
  }
  return { assembly: assembly || null, database };
}

async function put(libraryDir, dir, name, data) {
  const incoming = path.join(dir, `.${name}.${process.pid}.part`);
  await guarded.remove(libraryDir, incoming, { force: true });
  await guarded.writeFile(libraryDir, incoming, data, { mode: 0o644 });
  await fsp.rename(incoming, path.join(dir, name));
  return { name, bytes: data.length, sha256: sha256(data) };
}

// Fetches what is missing for one proteome version and writes it. Returns
// annotation.json. A part that cannot exist is recorded as unavailable with the
// reason; a network or server failure throws and nothing is recorded.
async function fetchAnnotation(libraryDir, version, { onPhase = () => {} } = {}) {
  const dir = releaseFolder(libraryDir, version);
  if (!(await store.diskState(libraryDir, version)).exists) throw new Error('The proteome is no longer in the library.');
  const { assembly, database } = await proteomeFacts(libraryDir, version);
  const record = {
    schema: 1,
    upid: version.upid,
    release: version.release,
    assembly: assembly ? { id: assembly.id, level: assembly.level || '', url: assembly.url || '' } : null,
    genome: null,
    uniprot: null,
    fetchedAt: null,
    addedBy: `${manifest.id} ${manifest.version}`
  };

  onPhase('genome annotation from NCBI');
  const got = await ncbi.fetchAssembly(assembly && assembly.id);
  if (!got.available) {
    record.genome = { status: 'unavailable', reason: got.reason };
  } else {
    const files = {};
    for (const [key, name, file] of [['gff', GFF_FILE, got.gff], ['proteins', PROTEIN_FILE, got.proteins]]) {
      if (!file) continue;
      files[key] = { ...(await put(libraryDir, dir, name, file.data)), originalName: file.name, url: file.url, md5: file.md5, md5Checked: file.md5Checked };
    }
    record.genome = { status: 'ok', source: ncbi.SOURCE, folderUrl: got.folderUrl, files };
  }

  if (database === 'uniparc') {
    record.uniprot = { status: 'unavailable', reason: 'UniProt keeps this proteome only in UniParc: its sequences have no gene names and no annotation.' };
  } else {
    onPhase('annotation table from UniProt');
    const isoforms = version.release.endsWith('i');
    const table = await uniprot.proteomeTable({ upid: version.upid, isoforms, fields: uniprotAnnotation.FIELDS });
    const rows = table.text.split('\n').filter(Boolean).length - 1;
    if (rows <= 0) {
      record.uniprot = { status: 'unavailable', reason: 'UniProt returned no annotation for this proteome.' };
    } else {
      record.uniprot = {
        status: 'ok',
        source: 'UniProtKB REST API (uniprotkb/stream, tsv)',
        release: table.release,
        fields: uniprotAnnotation.FIELDS,
        entries: rows,
        files: { table: await put(libraryDir, dir, TABLE_FILE, await gzip(Buffer.from(table.text))) }
      };
    }
  }

  record.fetchedAt = new Date().toISOString();
  await put(libraryDir, dir, ANNOTATION_META, Buffer.from(`${JSON.stringify(record, null, 2)}\n`));
  return record;
}

// Fetches run in this process; the page asks how far they are. A failure is
// remembered until the next try.
const jobs = new Map(); // release folder -> { state, phase, error }

function jobOf(libraryDir, version) {
  return jobs.get(releaseFolder(libraryDir, version)) || null;
}

// Starts the fetch unless one is already running for this version. Returns the
// job's state at once.
function start(libraryDir, version, { force = false } = {}) {
  const key = releaseFolder(libraryDir, version);
  const current = jobs.get(key);
  if (current && current.state === 'running') return current;
  if ([...jobs.values()].filter(j => j.state === 'running').length >= MAX_RUNNING) {
    throw httpError(429, 'Several annotation downloads are running. Try again in a few minutes.');
  }
  const job = { state: 'running', phase: 'starting', error: '' };
  jobs.set(key, job);
  job.done = (async () => {
    try {
      if (force || !(await readRecord(libraryDir, version))) {
        await fetchAnnotation(libraryDir, version, { onPhase: phase => { job.phase = phase; } });
      }
      jobs.delete(key);
    } catch (err) {
      job.state = 'failed';
      job.error = String(err.message || 'The annotation could not be fetched.').replace(/\/[\w./-]{3,}/g, '…').slice(0, 300);
      console.error('AlphaPulldown annotation:', err.message);
    }
  })();
  return job;
}

module.exports = { ANNOTATION_META, GFF_FILE, PROTEIN_FILE, TABLE_FILE, readRecord, readText, fetchAnnotation, start, jobOf };
