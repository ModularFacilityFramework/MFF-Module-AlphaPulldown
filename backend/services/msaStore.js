// THE shared store of MSAs and features: one folder of the shared library,
// features/msa_<tag>_<hash of the sequence databases>, holding one file per
// protein sequence. Every precompute and every job looks a sequence up here
// first and writes here what it had to compute. Neither the template date, the
// proteome nor the run is part of the name. The software is enforced by the
// jobs (provenance.js): a different AlphaFold 3 needs a new feature set tag,
// which is a new store.
//
//   seq_<first 16 of sha256>_af3_input.json.xz   one per sequence
//   index/<sha256 of the upper-case sequence>.json
//   set.json, environment.json, .locks/
//
// Protein names are given by links in the folders that use the features.
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const files = require('./workspaceFiles');
const library = require('./libraryStore');
const paths = require('./libraryPaths');
const reuse = require('./featureReuse');
const { featureNameOf } = require('./msaPlan');
const { isBrokenLink } = require('./featureFiles');
const methods = require('./msaMethods');

const EXTENSIONS = ['json.xz', 'json'];
// what other modules read to find the store
const MARKER = 'msa-store.json';
const COPIES_AT_ONCE = 6;

const stemOf = sha => `seq_${sha.slice(0, 16)}`;

// The store's name for the sequence databases now in `dataDir`; '' when they
// cannot be seen (nothing is stored or looked up then). Only jackhmmer's store
// is named from the databases of this module: MMseqs2's is named when its
// service is there, and until then it has no name ('').
async function keyFor(dataDir, tag, method = methods.JACKHMMER) {
  if (method !== methods.JACKHMMER) return '';
  const databases = await reuse.databasesOnDisk(dataDir);
  if (!databases) return '';
  const hash = crypto.createHash('sha256').update(JSON.stringify([paths.FEATURE_FORMAT, databases])).digest('hex').slice(0, 8);
  return `msa_${tag}_${hash}`;
}

async function writeMarker(libraryDir, key, dataDir) {
  const file = path.join(libraryDir, 'features', MARKER);
  const body = `${JSON.stringify({
    schema: 1, dir: key, format: paths.FEATURE_FORMAT, databases: JSON.parse(await reuse.databasesOnDisk(dataDir)),
    file: 'seq_<first 16 of sha256>_af3_input.json[.xz]', index: 'index/<sha256 of the upper-case sequence>.json'
  }, null, 2)}\n`;
  await writeIfChanged(libraryDir, file, body);
  // where each method's store is (a store another method made is kept in the list)
  const stores = await methods.storesOf(libraryDir);
  const list = `${JSON.stringify({ schema: 2, stores: Object.fromEntries(Object.entries({ ...stores, [methods.JACKHMMER]: key }).map(([m, dir]) => [m, { dir }])) }, null, 2)}\n`;
  await writeIfChanged(libraryDir, path.join(libraryDir, 'features', methods.MARKERS), list);
}

async function writeIfChanged(libraryDir, file, body) {
  const known = await files.readFile(libraryDir, file, 'utf8', { maxBytes: 64 * 1024 }).catch(() => '');
  if (known === body) return;
  const tmp = path.join(libraryDir, 'features', `.new.${crypto.randomBytes(8).toString('hex')}`);
  await fsp.writeFile(tmp, body, { flag: 'wx', mode: 0o644 }).then(() => fsp.rename(tmp, file)).catch(() => fsp.rm(tmp, { force: true }));
}

// The store's folder, made when it is not there. Null when it cannot be named.
async function ensure(libraryDir, { dataDir, tag }, { service = false } = {}) {
  if (!libraryDir) return null;
  const key = await keyFor(dataDir, tag);
  if (!key) return null;
  const dir = await library.ensureFeatureSet(libraryDir, key, { config: { tag, format: paths.FEATURE_FORMAT, databaseDir: dataDir } }, { service });
  await writeMarker(libraryDir, key, dataDir);
  return { key, dir };
}

// The sequences (sha256) the store holds.
async function held(libraryDir, key) {
  const names = await files.readdir(libraryDir, path.join(paths.featureSetDir(libraryDir, key), 'index')).catch(err => {
    if (err.code === 'ENOENT' || err.outsideWorkspace) return [];
    throw err;
  });
  return new Set(names.map(n => (/^([0-9a-f]{64})\.json$/.exec(n) || [])[1]).filter(Boolean));
}

// The stored feature file of a sequence, as { file, size, mtime }; null when
// there is none.
async function fileOf(libraryDir, key, sha) {
  const dir = paths.featureSetDir(libraryDir, key);
  for (const ext of EXTENSIONS) {
    const file = path.join(dir, `${stemOf(sha)}_af3_input.${ext}`);
    const info = await fsp.lstat(file).catch(() => null);
    if (info && info.isFile()) return { file, size: info.size, mtime: info.mtimeMs, ext };
  }
  return null;
}

// Gives proteins of `proteins` ({ name, sequence }) that the store holds their
// names in `featuresDir`, as links. A real file of that name is replaced only
// when `replaceFiles` is true and the store holds that sequence. Resolves to the
// names linked.
async function linkInto(rootPath, featuresDir, libraryDir, key, proteins, { replaceFiles = false } = {}) {
  const have = await held(libraryDir, key);
  const linked = new Set();
  if (proteins.length === 0) return linked;
  await files.mkdir(rootPath, featuresDir);
  // the folder is checked once; a link in it is only ever replaced (renamed over), never written through
  await files.assertInside(rootPath, featuresDir);
  for (const protein of proteins) {
    if (!protein.sequence || featureNameOf(`${protein.name}_af3_input.json`) !== protein.name) continue;
    const sha = reuse.shaOf(protein.sequence);
    if (!have.has(sha)) continue;
    const found = await fileOf(libraryDir, key, sha);
    if (!found) continue;
    const link = path.join(featuresDir, `${protein.name}_af3_input.${found.ext}`);
    const there = await fsp.lstat(link).catch(() => null);
    if (there && !there.isSymbolicLink() && !(replaceFiles && there.isFile())) continue;
    const tmp = path.join(featuresDir, `.link.${crypto.randomBytes(8).toString('hex')}`);
    await fsp.symlink(found.file, tmp);
    await fsp.rename(tmp, link);
    // the other extension would be found first by some readers
    const other = path.join(featuresDir, `${protein.name}_af3_input.${found.ext === 'json' ? 'json.xz' : 'json'}`);
    const old = await fsp.lstat(other).catch(() => null);
    if (old && old.isSymbolicLink()) await fsp.rm(other, { force: true });
    linked.add(protein.name);
  }
  return linked;
}

// Gives again their names to proteins whose link in `featuresDir` points at
// nothing (the store or the library moved since): the store's file for the
// sequence is linked in its place, after copying the protein into the store
// from another feature set when the store does not hold it yet. Links that
// work, and names with no link, are left alone. Resolves to the names linked.
async function relinkBroken(rootPath, featuresDir, libraryDir, { key, dataDir }, proteins) {
  const broken = [];
  if (proteins.length === 0) return new Set();
  const present = await fsp.lstat(featuresDir).catch(() => null);
  if (!present) return new Set();
  await files.assertInside(rootPath, featuresDir);
  for (const protein of proteins) {
    if (!protein.sequence || featureNameOf(`${protein.name}_af3_input.json`) !== protein.name) continue;
    for (const ext of EXTENSIONS) {
      const link = path.join(featuresDir, `${protein.name}_af3_input.${ext}`);
      if (await isBrokenLink(link)) { broken.push(protein); break; }
    }
  }
  if (broken.length === 0) return new Set();
  const have = await held(libraryDir, key);
  const absent = broken.filter(p => !have.has(reuse.shaOf(p.sequence)));
  if (absent.length > 0) await bring(libraryDir, key, await reuse.find(libraryDir, { dataDir, targetKey: key, proteins: absent }));
  return linkInto(rootPath, featuresDir, libraryDir, key, broken);
}

// Copies proteins reuse.find found elsewhere into the store (nothing is
// computed). Resolves to those of `found` that could not be copied.
async function bring(libraryDir, key, found, options) {
  const bySha = new Map([...found.values()].map(item => [item.sha, item]));
  const missed = await reuse.adopt(libraryDir, key, [...bySha.values()].map(item => ({ ...item, name: stemOf(item.sha) })), options);
  return missed.map(item => bySha.get(item.sha));
}

// sources already looked at since the backend started: '<folder>/<file>' -> sha
const known = new Map();

async function recordsBySha(libraryDir, dir) {
  const names = await files.readdir(libraryDir, path.join(dir, 'index')).catch(() => []);
  return names.map(n => (/^([0-9a-f]{64})\.json$/.exec(n) || [])[1]).filter(Boolean);
}

// Brings the feature files of one folder into the store, without computing
// anything: each is copied under its sequence, unless the store has it. The
// folder is left as it is. root: what `dir` must stay inside (the library, or a
// user's workspace). own: a folder of this module's own jobs, whose older
// records do not say how they were made. Returns { files, added, duplicates,
// skipped }.
async function absorbFolder(libraryDir, key, { root, dir, own }) {
  const counts = { files: 0, added: 0, duplicates: 0, skipped: 0 };
  const names = await files.readdir(root, dir).catch(err => { if (err.code === 'ENOENT' || err.outsideWorkspace) return []; throw err; });
  const features = [];
  for (const name of names.filter(featureNameOf)) {
    // a link is a name given to a file that is somewhere else
    const info = await fsp.lstat(path.join(dir, name)).catch(() => null);
    if (info && info.isFile()) features.push(name);
  }
  counts.files = features.length;
  if (features.length === 0) return counts;
  // which file holds which sequence, from the records, read once
  if (features.some(f => !known.has(path.join(dir, f)))) {
    for (const sha of await recordsBySha(root, dir)) {
      const record = await library.readJson(root, path.join(dir, 'index', `${sha}.json`)).catch(() => null);
      const file = record && String(record.file || '');
      if (!file || file !== path.basename(file) || record.sha256 !== sha) continue;
      // another module's folder says itself how the features were made
      if (!own && !(record.search === 'database' && record.templates === true)) known.set(path.join(dir, file), '');
      else known.set(path.join(dir, file), sha);
    }
  }
  const have = await held(libraryDir, key);
  const queue = [];
  for (const file of features) {
    const sha = known.get(path.join(dir, file));
    if (sha === '') counts.skipped += 1;
    else if (sha && have.has(sha)) counts.duplicates += 1;
    else if (sha === undefined && !own) counts.skipped += 1;
    else queue.push({ file, sha });
  }
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const source = path.join(dir, item.file);
      try {
        const added = await reuse.addFile(libraryDir, key, { root, file: source, stemOf });
        if (!added) {
          counts.skipped += 1;
          known.set(source, '');
          continue;
        }
        known.set(source, added.sha);
        if (added.copied) counts.added += 1;
        else counts.duplicates += 1;
      } catch (err) {
        counts.skipped += 1;
        console.error(`[alphapulldown] ${source} could not be brought into the shared store:`, err.message);
      }
    }
  };
  await Promise.all(Array.from({ length: COPIES_AT_ONCE }, worker));
  return counts;
}

// Brings every compatible feature set of the library into the store. Returns
// the totals of absorbFolder, plus how many folders were read.
async function absorbLibrary(libraryDir, key, { dataDir }) {
  const totals = { folders: 0, files: 0, added: 0, duplicates: 0, skipped: 0 };
  const sets = await reuse.compatible(libraryDir, { dataDir, targetKey: key });
  const add = async (set, own) => {
    const counts = await absorbFolder(libraryDir, key, { root: libraryDir, dir: set.dir, own });
    totals.folders += 1;
    for (const name of Object.keys(counts)) totals[name] += counts[name];
  };
  for (const set of sets.own) await add(set, true);
  for (const set of sets.abcfold) await add(set, false);
  return totals;
}

module.exports = { MARKER, stemOf, keyFor, ensure, held, fileOf, linkInto, relinkBroken, bring, absorbFolder, absorbLibrary };
