// A protein whose sequence already has finished features in some feature set of
// the shared library (another proteome's, another template date's, or one of the
// ABCFold module's) is not searched again: its file is copied into the set that
// wants it, the shared store (msaStore.js).
//
// A source set counts when it was made with the same software and the sequence
// databases now on disk, whatever its template date (templates can be redone
// without the MSA): a set of this module with the same tag (same AlphaPulldown and AlphaFold
// 3), or one the ABCFold module made by searching the local databases (same
// AlphaFold 3). MMseqs2 searches never count. Sets are in a folder others can
// write to: a file is copied only when the sequence inside it is the one asked
// for.
const crypto = require('crypto');
const fsp = require('fs').promises;
const { constants } = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const files = require('./workspaceFiles');
const store = require('./libraryStore');
const paths = require('./libraryPaths');
const { featureNameOf } = require('./msaPlan');

// The sequence databases whose searches make the stored MSAs (the same files
// the jobs record, see provenance.js).
const SEQUENCE_DBS = [/^uniref90_.*\.fa$/, /^mgy_clusters_.*\.fa$/, /^uniprot_all_.*\.fa$/, /^bfd-first_non_consensus_sequences\.fasta$/];
const SET_KEY = /^UP\d{9}_\d{4}_\d{2}i?_(?:all|reviewed)_(.+)_[0-9a-f]{8}$/;
const STORE_KEY = /^msa_(.+)_[0-9a-f]{8}$/;
const tagOf = key => (SET_KEY.exec(key) || STORE_KEY.exec(key) || [])[1];
const ABCFOLD_SET = /^abcfold_af3db_[0-9a-f]{8}$/;
const RECORD = /^([0-9a-f]{64})\.json$/;
const COPIES_AT_ONCE = 6;
const MAX_RECORD_BYTES = 1024 * 1024;
// how far into a file its sequence is looked for when its length is not known
const LONGEST_SEQUENCE = 40000;

// sources that turned out not to hold what they say: not offered again while
// the backend runs ('<library>/<set>/<sha>')
const unusable = new Set();

const shaOf = sequence => crypto.createHash('sha256').update(String(sequence).toUpperCase()).digest('hex');

const isSequenceDb = name => SEQUENCE_DBS.some(p => p.test(String(name)));
const listed = databases => JSON.stringify(databases.map(d => [d.name, d.bytes]).sort((a, b) => a[0].localeCompare(b[0])));

// The sequence databases in the folder now; '' when none can be seen.
async function databasesOnDisk(dataDir) {
  const names = dataDir ? await fsp.readdir(dataDir).catch(() => []) : [];
  const found = [];
  for (const name of names.filter(isSequenceDb)) {
    const info = await fsp.stat(path.join(dataDir, name)).catch(() => null);
    if (info && info.isFile()) found.push({ name, bytes: info.size });
  }
  return found.length ? listed(found) : '';
}

const softwareOf = env => JSON.stringify([env.software.alphapulldown, env.software.alphafold3]);
const databasesOf = env => listed(env.databases.filter(d => d.bytes !== null && d.bytes !== undefined && isSequenceDb(d.name)));

// A set's folder; `key` is one of the two name shapes above.
function folderOf(libraryDir, key) {
  return ABCFOLD_SET.test(key) ? path.join(libraryDir, 'features', key) : paths.featureSetDir(libraryDir, key);
}

async function describe(libraryDir, key) {
  try {
    const dir = folderOf(libraryDir, key);
    const set = await store.readJson(libraryDir, path.join(dir, paths.SET_FILE));
    if (!set) return null;
    const env = set.environment || await store.readJson(libraryDir, path.join(dir, 'environment.json'));
    const usable = env && env.software && Array.isArray(env.databases);
    return { key, dir, env: usable ? env : null };
  } catch (err) {
    return null;
  }
}

// Records written before they said how the features were made are this
// module's own, which always searched the databases with templates.
const searchedHere = (record, own = false) => !!record
  && (record.search === 'database' || (own && record.search === undefined))
  && (record.templates === true || (own && record.templates === undefined));

async function recordOf(libraryDir, key, sha) {
  return store.readJson(libraryDir, path.join(folderOf(libraryDir, key), 'index', `${sha}.json`)).catch(() => null);
}

// The folders whose features can go into the set `targetKey`: made with the
// databases now on disk and the same software. { own, abcfold, onDisk }; own are
// this module's sets of the same tag, the set itself first, then the last made.
// For the shared store only AlphaFold 3 has to match: it holds MSAs.
async function compatible(libraryDir, { dataDir, targetKey }) {
  const none = { own: [], abcfold: [] };
  const onDisk = await databasesOnDisk(dataDir);
  if (!onDisk) return none;
  const tag = tagOf(targetKey);
  const root = path.join(libraryDir, 'features');
  const names = await files.readdir(libraryDir, root).catch(err => { if (err.code === 'ENOENT') return []; throw err; });
  const own = [];
  const abcfold = [];
  for (const key of names) {
    const match = SET_KEY.exec(key);
    if (!(match && match[1] === tag) && !ABCFOLD_SET.test(key)) continue;
    const set = await describe(libraryDir, key);
    if (set && set.env && databasesOf(set.env) === onDisk) (match ? own : abcfold).push(set);
  }
  if (own.length + abcfold.length === 0) return none;
  // the software the target was built with; a new set takes what ran last
  const target = await describe(libraryDir, targetKey);
  const latest = own.slice().sort((a, b) => String(b.env.capturedAt).localeCompare(String(a.env.capturedAt)))[0];
  const now = target && target.env ? target.env : latest && latest.env;
  if (!now) return none;
  const same = set => (STORE_KEY.test(targetKey)
    ? set.env.software.alphafold3 === now.software.alphafold3
    : softwareOf(set.env) === softwareOf(now));
  return {
    own: own.filter(same).sort((a, b) => Number(b.key === targetKey) - Number(a.key === targetKey) || String(b.env.capturedAt).localeCompare(String(a.env.capturedAt))),
    // (ABCFold records no AlphaPulldown: its AlphaFold 3 is what has to match)
    abcfold: abcfold.filter(set => set.env.software.alphafold3 === now.software.alphafold3)
  };
}

// Where the features of proteins not yet in the set `targetKey` can be taken
// from: Map name -> { name, sequence, sha, key }. proteins: { name, sequence,
// length }. Reads folder listings only; nothing is written.
async function find(libraryDir, { dataDir, targetKey, proteins }) {
  const found = new Map();
  if (!libraryDir || proteins.length === 0) return found;
  const sets = await compatible(libraryDir, { dataDir, targetKey });
  if (sets.own.length + sets.abcfold.length === 0) return found;
  const listing = async set => (await files.readdir(libraryDir, path.join(set.dir, 'index')).catch(() => []))
    .map(record => (RECORD.exec(record) || [])[1]).filter(Boolean);
  const sources = async list => {
    const at = new Map(); // sha -> set key
    for (const set of list) {
      for (const sha of await listing(set)) if (!at.has(sha) && !unusable.has(`${libraryDir}/${set.key}/${sha}`)) at.set(sha, set.key);
    }
    return at;
  };
  const held = await sources(sets.own);
  const elsewhere = await sources(sets.abcfold);
  for (const protein of proteins) {
    if (!protein.sequence) continue;
    const sha = shaOf(protein.sequence);
    let key = held.get(sha);
    if (!key && elsewhere.has(sha)) {
      // their folders say in each record how the features were made
      if (searchedHere(await recordOf(libraryDir, elsewhere.get(sha), sha))) key = elsewhere.get(sha);
    }
    if (key) found.set(protein.name, { name: protein.name, length: protein.length, sequence: protein.sequence, sha, key });
  }
  return found;
}

// The sequence written in a feature file: it is near the start, so only the
// start is read. handle: the open file.
function sequenceInside(handle, file, length) {
  const wanted = length + 64 * 1024;
  const match = text => (/"sequence"\s*:\s*"([A-Za-z]+)"/.exec(text) || [])[1];
  if (!file.endsWith('.xz')) {
    const buffer = Buffer.alloc(wanted);
    return handle.read(buffer, 0, wanted, 0).then(({ bytesRead }) => match(buffer.toString('utf8', 0, bytesRead)) || '');
  }
  return new Promise((resolve, reject) => {
    const xz = spawn('xz', ['-dc', '--memlimit-decompress=512MiB'], { stdio: [handle.fd, 'pipe', 'ignore'] });
    let text = '';
    let answered = false;
    const answer = value => {
      if (answered) return;
      answered = true;
      xz.stdout.destroy();
      xz.kill('SIGKILL');
      resolve(value || '');
    };
    xz.on('error', reject);
    xz.stdout.on('data', chunk => {
      text += chunk.toString('utf8');
      const found = match(text);
      if (found || text.length > wanted) answer(found);
    });
    xz.stdout.on('end', () => answer(match(text)));
  });
}

// Puts `source` (a path or a string) at `target` whole or not at all; what is
// there is never replaced.
async function publish(libraryDir, target, write) {
  const tmp = path.join(path.dirname(target), `.new.reuse.${crypto.randomBytes(8).toString('hex')}`);
  await files.assertInside(libraryDir, tmp);
  try {
    const handle = await fsp.open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
    try {
      await write(handle);
      await handle.chmod(0o644);
    } finally {
      await handle.close();
    }
    try {
      await fsp.link(tmp, target);
    } catch (err) {
      if (err.code === 'EEXIST') return;
      // a file system without hard links
      if (await fsp.lstat(target).catch(() => null)) return;
      await fsp.rename(tmp, target);
    }
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}

async function copyBytes(from, to) {
  const buffer = Buffer.alloc(1024 * 1024);
  let at = 0;
  for (;;) {
    const { bytesRead } = await from.read(buffer, 0, buffer.length, at);
    if (bytesRead === 0) return;
    await to.write(buffer, 0, bytesRead, at);
    at += bytesRead;
  }
}

// Copies one protein's features into the set `targetKey`, with its index
// record. False when the source does not hold what it says.
async function copy(libraryDir, targetKey, item) {
  const from = folderOf(libraryDir, item.key);
  const to = paths.featureSetDir(libraryDir, targetKey);
  const record = await recordOf(libraryDir, item.key, item.sha);
  if (!searchedHere(record, !ABCFOLD_SET.test(item.key)) || record.sha256 !== item.sha) return false;
  const file = String(record.file || '');
  if (file !== path.basename(file) || !featureNameOf(file) || JSON.stringify(record).length > MAX_RECORD_BYTES) return false;
  const made = `${item.name}_af3_input.json${file.endsWith('.xz') ? '.xz' : ''}`;
  if (featureNameOf(made) !== item.name) return false;
  const source = await files.openForRead(libraryDir, path.join(from, file));
  try {
    // the offset xz reads from is the handle's own, which the copy below leaves alone
    const sequence = await sequenceInside(source, file, item.sequence.length);
    if (shaOf(sequence) !== item.sha) return false;
    const info = await source.stat();
    await publish(libraryDir, path.join(to, made), async handle => {
      await copyBytes(source, handle);
      // as old as the features are: redoing old templates goes by this time
      await handle.utimes(info.atime, info.mtime);
    });
  } finally {
    await source.close();
  }
  const index = path.join(to, 'index', `${item.sha}.json`);
  if (!(await fsp.lstat(index).catch(() => null))) {
    const body = `${JSON.stringify({ sha256: item.sha, length: item.sequence.length, sequence: item.sequence.toUpperCase(), file: made, templates: true, search: 'database' })}\n`;
    await publish(libraryDir, index, handle => handle.writeFile(body));
  }
  return true;
}

// Copies one feature file, wherever it is inside `root`, into the set
// `targetKey` under stemOf(sha) of the sequence it holds. Null when no sequence
// can be read from it; { sha, copied: false } when the set has it.
async function addFile(libraryDir, targetKey, { root, file, stemOf }) {
  const to = paths.featureSetDir(libraryDir, targetKey);
  const source = await files.openForRead(root, file);
  try {
    const sequence = (await sequenceInside(source, file, LONGEST_SEQUENCE)).toUpperCase();
    if (!sequence) return null;
    const sha = shaOf(sequence);
    const index = path.join(to, 'index', `${sha}.json`);
    if (await fsp.lstat(index).catch(() => null)) return { sha, copied: false };
    const made = `${stemOf(sha)}_af3_input.json${file.endsWith('.xz') ? '.xz' : ''}`;
    const info = await source.stat();
    await publish(libraryDir, path.join(to, made), async handle => {
      await copyBytes(source, handle);
      await handle.utimes(info.atime, info.mtime);
    });
    const body = `${JSON.stringify({ sha256: sha, length: sequence.length, sequence, file: made, templates: true, search: 'database' })}\n`;
    await publish(libraryDir, index, handle => handle.writeFile(body));
    return { sha, copied: true };
  } finally {
    await source.close();
  }
}

const copying = new Map(); // set key -> { left, done: Promise }

// How many proteins are being copied into a set right now.
const copyingInto = key => (copying.has(key) ? copying.get(key).left : 0);

// Copies the found proteins into their set, a few at a time. Resolves to those
// that could not be copied (they have to be searched). One copy run per set at
// a time: a second call waits for the first and then does what is still missing.
// stopped(): resolves true when nothing more should be copied.
async function adopt(libraryDir, targetKey, items, { stopped = async () => false } = {}) {
  while (copying.has(targetKey)) await copying.get(targetKey).done;
  if (items.length === 0) return [];
  let release;
  const state = { left: items.length, done: new Promise(resolve => { release = resolve; }) };
  copying.set(targetKey, state);
  const missed = [];
  try {
    const dir = paths.featureSetDir(libraryDir, targetKey);
    await files.assertInside(libraryDir, path.join(dir, 'index'));
    const there = new Set((await files.readdir(libraryDir, dir)).map(featureNameOf).filter(Boolean));
    const queue = items.filter(item => !there.has(item.name));
    state.left = queue.length;
    let halt = false;
    const worker = async () => {
      while (!halt) {
        if (await stopped()) {
          halt = true;
          break;
        }
        const item = queue.shift();
        if (!item) break;
        let ok = false;
        try {
          ok = await copy(libraryDir, targetKey, item);
          if (!ok) unusable.add(`${libraryDir}/${item.key}/${item.sha}`);
        } catch (err) {
          if (err.outsideWorkspace) unusable.add(`${libraryDir}/${item.key}/${item.sha}`);
          console.error(`[alphapulldown] features of ${item.name} could not be copied from ${item.key}:`, err.message);
        }
        if (!ok) missed.push(item);
        state.left -= 1;
      }
    };
    await Promise.all(Array.from({ length: COPIES_AT_ONCE }, worker));
    return missed;
  } finally {
    copying.delete(targetKey);
    release();
  }
}

module.exports = { shaOf, isSequenceDb, databasesOnDisk, compatible, find, copy, addFile, adopt, copyingInto };
