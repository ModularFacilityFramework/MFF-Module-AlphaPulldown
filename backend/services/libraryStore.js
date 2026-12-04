// The shared library on disk: UniProt reference proteomes (one immutable copy
// per UniProt release, shared by every user) and the feature sets built from
// them. Layout and naming are in libraryPaths.js; this file does the disk
// work. Downloads run in this process and their progress is polled by the
// frontend, the same way the per-user proteome store worked before.
//
// Every proteome folder carries metadata.json beside proteome.fasta, so the
// library is documented on disk as well as in the database: if the database
// were lost, the sidecars alone say what each file is and where it came from.
const fs = require('fs').promises;
const path = require('path');
const { parseUniprotFasta } = require('./proteomeIndex');
const paths = require('./libraryPaths');

const MAX_CACHED_INDEXES = 2;
const FEATURE_FILE = /_af3_input\.json(\.xz)?$/;
const GROUP_WRITABLE = 0o2775;

const indexes = new Map(); // absolute file path -> { mtimeMs, entries }

const README = `AlphaPulldown shared library (MFF-Module-AlphaPulldown)

proteomes/<Genus_species>_<strain>_<UPID>/<UniProt release>/
    proteome_all.fasta        one UniProt proteome, exactly as downloaded
    proteome_reviewed.fasta   its reviewed (Swiss-Prot) entries, when it has any
    metadata.json             organism, taxonomy, assembly, counts, release,
                              download date, SHA-256 of each file, source
features/<feature set>/
    set.json                     the build configuration, software and databases
    <name>_af3_input.json.xz     AlphaPulldown input features, one per protein

Folders are immutable: a newer UniProt release or a new software/database
configuration is a new folder, never an edit. A release downloaded with
isoforms is its own folder, <release>_isoforms. Do not copy these files into
project folders; jobs link to them. (Older downloads kept in
proteomes/<UPID>/<release>/<all|reviewed>/proteome.fasta are still read.)
`;

// Creates the folders and the README, and proves the backend can write there.
async function ensureLayout(libraryDir) {
  if (!paths.isValidLibraryDir(libraryDir)) throw new Error('The library folder must be an absolute path of plain characters.');
  for (const dir of [libraryDir, path.join(libraryDir, 'proteomes'), path.join(libraryDir, 'features')]) {
    await fs.mkdir(dir, { recursive: true });
    await fs.chmod(dir, GROUP_WRITABLE).catch(() => {});
  }
  const probe = path.join(libraryDir, `.write-test-${process.pid}`);
  await fs.writeFile(probe, 'ok');
  await fs.rm(probe, { force: true });
  await fs.writeFile(path.join(libraryDir, 'README.txt'), README, { flag: 'wx' }).catch(err => {
    if (err.code !== 'EEXIST') throw err;
  });
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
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
  return readJson(paths.proteomeMetaFile(libraryDir, version));
}

async function statOrNull(file) {
  try {
    return await fs.stat(file);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// What is on disk for one version: the file's size and the release folder.
async function diskState(libraryDir, version) {
  const file = paths.proteomeFile(libraryDir, version);
  const stat = await statOrNull(file);
  return { dir: path.dirname(file), file, exists: !!stat, bytes: stat ? stat.size : 0 };
}

async function loadIndex(libraryDir, version) {
  const filePath = paths.proteomeFile(libraryDir, version);
  const stat = await fs.stat(filePath);
  const cached = indexes.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.entries;
  const entries = parseUniprotFasta(await fs.readFile(filePath, 'utf8'));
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
    await fs.rm(dir, { recursive: true, force: true });
    return;
  }
  await fs.rm(file, { force: true });
  const left = (await fs.readdir(dir).catch(() => [])).filter(n => /^proteome_.*\.fasta$/.test(n));
  if (left.length === 0) {
    await fs.rm(dir, { recursive: true, force: true });
    // the proteome's own folder goes with its last release
    await fs.rmdir(path.dirname(dir)).catch(() => {});
  }
}

// Creates the folder of one feature set and its set.json (the immutable part:
// which proteome version and which build configuration). The software and
// database record is added by the first job that builds into the set.
async function ensureFeatureSet(libraryDir, key, description) {
  const dir = paths.featureSetDir(libraryDir, key);
  await fs.mkdir(path.join(dir, paths.LOCKS_DIRNAME), { recursive: true });
  await fs.chmod(dir, GROUP_WRITABLE).catch(() => {});
  await fs.chmod(path.join(dir, paths.LOCKS_DIRNAME), GROUP_WRITABLE).catch(() => {});
  const file = path.join(dir, paths.SET_FILE);
  const body = { schema: 1, key, ...description, createdAt: new Date().toISOString(), environment: null };
  await fs.writeFile(file, `${JSON.stringify(body, null, 2)}\n`, { flag: 'wx', mode: 0o664 }).catch(err => {
    if (err.code !== 'EEXIST') throw err;
  });
  return dir;
}

async function readFeatureSet(libraryDir, key) {
  return readJson(path.join(paths.featureSetDir(libraryDir, key), paths.SET_FILE));
}

async function countFeatures(libraryDir, key) {
  try {
    const names = await fs.readdir(paths.featureSetDir(libraryDir, key));
    return names.filter(n => FEATURE_FILE.test(n)).length;
  } catch (err) {
    if (err.code === 'ENOENT') return 0;
    throw err;
  }
}

async function removeFeatureSet(libraryDir, key) {
  await fs.rm(paths.featureSetDir(libraryDir, key), { recursive: true, force: true });
}

module.exports = {
  GROUP_WRITABLE,
  ensureLayout,
  readJson,
  findProteomeFolder,
  diskState,
  readProteomeMetadata,
  loadIndex,
  removeProteome,
  ensureFeatureSet,
  readFeatureSet,
  countFeatures,
  removeFeatureSet
};
