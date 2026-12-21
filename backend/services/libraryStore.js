// The shared library on disk: UniProt reference proteomes (one immutable copy
// per UniProt release, shared by every user) and the feature sets built from
// them. Layout and naming are in libraryPaths.js; this file does the disk
// work. Downloads run in this process and their progress is polled by the
// frontend, the same way the per-user proteome store worked before.
//
// Every proteome folder carries metadata.json beside proteome.fasta, so the
// library is documented on disk as well as in the database: if the database
// were lost, the sidecars alone say what each file is and where it came from.
const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');
const { parseUniprotFasta } = require('./proteomeIndex');
const paths = require('./libraryPaths');
const files = require('./workspaceFiles');
const { httpError } = require('./httpError');
const { cleanEnvironment } = require('./provenance');

const MAX_CACHED_INDEXES = 2;
const FEATURE_FILE = /_af3_input\.json(\.xz)?$/;
// features/ and its sets are one data store that users' jobs, the precompute
// service and the other modules all add to: in these sticky folders an account
// can add files but not rename or remove another's. Lock folders are not
// sticky, since every job opens the same lock files. Everything else, the
// precompute service's job folders included, only the backend writes.
const GROUP_WRITABLE = 0o2775;
const ADD_ONLY = 0o3775;
const OWNER_WRITABLE = 0o2755;
const RUNS_DIRNAME = 'precompute-runs';
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_PROTEOME_BYTES = 500 * 1024 * 1024;

const indexes = new Map(); // absolute file path -> { mtimeMs, entries }

const README = `AlphaPulldown shared library (MFF-Module-AlphaPulldown)

proteomes/<Genus_species>_<strain>_<UPID>/<UniProt release>/
    proteome_all.fasta        one UniProt proteome, exactly as downloaded
    proteome_reviewed.fasta   its reviewed (Swiss-Prot) entries, when it has any
    metadata.json             organism, taxonomy, assembly, counts, release,
                              download date, SHA-256 of each file, source
    genome.gff.gz             gene positions and strands of the assembly (NCBI)
    genome_proteins.faa.gz    the protein sequences of those genes (NCBI)
    uniprot_annotation.tsv.gz UniProt's annotation of the entries
    annotation.json           source, date and checksum of those three files,
                              fetched when the Candidates tab first needs them
precompute-runs/<run>/           the job folders of the precompute service
features/<feature set>/
    set.json                     the build configuration, software and databases
    environment.json             what the first job found (copied into set.json)
    <name>_af3_input.json.xz     AlphaPulldown input features, one per protein
    index/<sha256>.json          {sha256, length, sequence, file} of a protein,
                                 named by the SHA-256 of its sequence
A feature file appears whole and is never replaced or removed (written under a
hidden .new.* name, then linked into place). Treat what is in features/ as data
written by others.

Folders are immutable: a newer UniProt release or a new software/database
configuration is a new folder, never an edit. A release downloaded with
isoforms is its own folder, <release>_isoforms. Do not copy these files into
project folders; jobs link to them. (Older downloads kept in
proteomes/<UPID>/<release>/<all|reviewed>/proteome.fasta are still read.)
`;

// Creates the folders and the README, and proves the backend can write there.
async function ensureLayout(libraryDir) {
  if (!paths.isValidLibraryDir(libraryDir)) throw new Error('The library folder must be an absolute path of plain characters.');
  await fs.mkdir(libraryDir, { recursive: true });
  const folders = [[libraryDir, OWNER_WRITABLE], [path.join(libraryDir, 'proteomes'), OWNER_WRITABLE], [path.join(libraryDir, 'features'), ADD_ONLY]];
  for (const [dir, mode] of folders) {
    await files.mkdir(libraryDir, dir);
    // (fails, harmlessly, for a folder another account owns)
    await files.chmodDir(libraryDir, dir, mode).catch(() => {});
  }
  const probe = path.join(libraryDir, `.write-test-${crypto.randomBytes(8).toString('hex')}`);
  await fs.writeFile(probe, 'ok', { flag: 'wx' });
  await fs.rm(probe, { force: true });
  await fs.writeFile(path.join(libraryDir, 'README.txt'), README, { flag: 'wx', mode: 0o644 }).catch(err => {
    if (err.code !== 'EEXIST') throw err;
  });
}

async function readJson(libraryDir, file) {
  try {
    return JSON.parse(await files.readFile(libraryDir, file, 'utf8', { maxBytes: MAX_JSON_BYTES }));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// The folder a proteome already has under proteomes/ in the current layout
// (<name>_<UPID>), whatever its name was when it was made; null if none.
async function findProteomeFolder(libraryDir, upid) {
  let names;
  try {
    names = await fs.readdir(path.join(libraryDir, 'proteomes'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  return names.find(n => n.endsWith(`_${upid}`) && paths.FOLDER_NAME.test(n)) || null;
}

// The proteome's own metadata.json (shared by its all and reviewed files).
async function readProteomeMetadata(libraryDir, version) {
  return readJson(libraryDir, paths.proteomeMetaFile(libraryDir, version));
}

async function statOrNull(libraryDir, file) {
  try {
    const info = await files.stat(libraryDir, file);
    return info.isFile() ? info : null;
  } catch (err) {
    if (err.code === 'ENOENT' || err.outsideWorkspace) return null;
    throw err;
  }
}

// What is on disk for one version: the file's size and the release folder.
async function diskState(libraryDir, version) {
  const file = paths.proteomeFile(libraryDir, version);
  const stat = await statOrNull(libraryDir, file);
  return { dir: path.dirname(file), file, exists: !!stat, bytes: stat ? stat.size : 0 };
}

async function loadIndex(libraryDir, version) {
  const filePath = paths.proteomeFile(libraryDir, version);
  const stat = await files.stat(libraryDir, filePath);
  const cached = indexes.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.entries;
  const entries = parseUniprotFasta(await files.readFile(libraryDir, filePath, 'utf8', { maxBytes: MAX_PROTEOME_BYTES }));
  indexes.delete(filePath);
  indexes.set(filePath, { mtimeMs: stat.mtimeMs, entries });
  while (indexes.size > MAX_CACHED_INDEXES) indexes.delete(indexes.keys().next().value);
  return entries;
}

// Removes one version's file. In the current layout the release folder (with
// its metadata) goes with the last FASTA it holds; an older folder goes whole.
async function removeProteome(libraryDir, version) {
  const file = paths.proteomeFile(libraryDir, version);
  const dir = paths.proteomeDir(libraryDir, version);
  indexes.delete(file);
  if (!version.folder) {
    await files.remove(libraryDir, dir, { recursive: true, force: true });
    return;
  }
  await files.remove(libraryDir, file, { force: true });
  const left = (await fs.readdir(dir).catch(() => [])).filter(n => /^proteome_.*\.fasta$/.test(n));
  if (left.length === 0) {
    await files.remove(libraryDir, dir, { recursive: true, force: true });
    // the proteome's own folder goes with its last release
    await fs.rmdir(path.dirname(dir)).catch(() => {});
  }
}

// Makes a folder the backend's alone to write, and says so when it cannot: the
// precompute service's jobs are refused from anything another account could
// write.
async function keepToBackend(libraryDir, dir) {
  await files.mkdir(libraryDir, dir);
  await files.chmodDir(libraryDir, dir, OWNER_WRITABLE).catch(err => { if (err.outsideWorkspace) throw err; });
  // (mkdir and chmodDir above have refused a place outside the library)
  const info = await fs.lstat(dir);
  if (info.uid !== process.getuid() || (info.mode & 0o022) !== 0) {
    const name = path.relative(libraryDir, dir) || 'the library folder';
    throw httpError(503, `The shared library is not set up for the precompute service: ${name} must belong to the account that runs MFF and be writable by it only. Tell whoever runs the server.`);
  }
}

// The precompute service writes only into a set folder the module itself made:
// a real folder (not a link) of the backend's account.
async function mustBeOurs(dir) {
  const info = await fs.lstat(dir);
  if (!info.isDirectory() || info.uid !== process.getuid()) {
    throw httpError(409, `The shared folder of this feature set (${path.basename(dir)}) was not made by MFF, so the precompute service will not write into it. Tell whoever runs the server.`);
  }
}

// An empty file every account of the group can lock, made once and never
// through a link.
async function lockFile(file) {
  let handle;
  try {
    handle = await fs.open(file, 'wx', 0o664);
  } catch (err) {
    // there already, or in a folder another account made
    if (['EEXIST', 'EACCES', 'EPERM'].includes(err.code)) return;
    throw err;
  }
  try {
    await handle.chmod(0o664);
  } finally {
    await handle.close();
  }
}

// Creates the folder of one feature set and its set.json (the immutable part:
// which proteome version and which build configuration). The software and
// database record is added by the first job that builds into the set.
// service: the precompute service is going to build into it.
async function ensureFeatureSet(libraryDir, key, description, { service = false } = {}) {
  const dir = paths.featureSetDir(libraryDir, key);
  const locks = path.join(dir, paths.LOCKS_DIRNAME);
  const index = path.join(dir, 'index');
  await files.mkdir(libraryDir, locks);
  await files.mkdir(libraryDir, index);
  // how each protein's set was made (provenance/<sha256>.json), written whole by the job that computed it
  const provenanceDir = path.join(dir, 'provenance');
  await files.mkdir(libraryDir, provenanceDir);
  // (fails, harmlessly, for a folder another account made)
  await files.chmodDir(libraryDir, path.join(libraryDir, 'features'), ADD_ONLY).catch(err => { if (err.outsideWorkspace) throw err; });
  await files.chmodDir(libraryDir, index, ADD_ONLY).catch(err => { if (err.outsideWorkspace) throw err; });
  await files.chmodDir(libraryDir, provenanceDir, ADD_ONLY).catch(err => { if (err.outsideWorkspace) throw err; });
  await files.chmodDir(libraryDir, dir, ADD_ONLY).catch(err => { if (err.outsideWorkspace) throw err; });
  await files.chmodDir(libraryDir, locks, GROUP_WRITABLE).catch(err => { if (err.outsideWorkspace) throw err; });
  if (service) {
    for (const folder of [dir, index, provenanceDir, locks]) await mustBeOurs(folder);
  }
  await lockFile(path.join(locks, 'set.lock'));
  const file = path.join(dir, paths.SET_FILE);
  const body = { schema: 1, key, ...description, createdAt: new Date().toISOString(), environment: null };
  await fs.writeFile(file, `${JSON.stringify(body, null, 2)}\n`, { flag: 'wx', mode: 0o644 }).catch(err => {
    if (err.code !== 'EEXIST') throw err;
  });
  return dir;
}

// set.json, with the environment the first job recorded beside it copied in
// (other readers of the library look for it there).
async function readFeatureSet(libraryDir, key) {
  const dir = paths.featureSetDir(libraryDir, key);
  const file = path.join(dir, paths.SET_FILE);
  const record = await readJson(libraryDir, file);
  if (!record || record.environment) return record;
  let environment = null;
  try {
    environment = cleanEnvironment(await readJson(libraryDir, path.join(dir, 'environment.json')));
  } catch (err) {
    environment = null;
  }
  if (!environment) return record;
  const merged = { ...record, environment };
  const tmp = path.join(dir, `.new.${crypto.randomBytes(8).toString('hex')}`);
  await fs.writeFile(tmp, `${JSON.stringify(merged, null, 2)}\n`, { flag: 'wx', mode: 0o644 })
    .then(() => fs.rename(tmp, file))
    .catch(() => fs.rm(tmp, { force: true }));
  return merged;
}

async function countFeatures(libraryDir, key) {
  try {
    const names = await files.readdir(libraryDir, paths.featureSetDir(libraryDir, key));
    return names.filter(n => FEATURE_FILE.test(n)).length;
  } catch (err) {
    if (err.code === 'ENOENT' || err.outsideWorkspace) return 0;
    throw err;
  }
}

module.exports = {
  OWNER_WRITABLE,
  RUNS_DIRNAME,
  keepToBackend,
  ensureLayout,
  readJson,
  findProteomeFolder,
  diskState,
  readProteomeMetadata,
  loadIndex,
  removeProteome,
  ensureFeatureSet,
  readFeatureSet,
  countFeatures
};
