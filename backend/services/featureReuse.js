// A protein whose sequence already has finished features in some feature set of
// the shared library (another proteome's, another template date's, or the same
// set under another name) is not searched again: its file is copied into the
// set that wants it, under the name that set knows the protein by.
//
// A source set counts when it was made with the same software and the sequence
// databases now on disk, and its templates are not newer than the date asked
// for: a set of this module with the same tag (same AlphaPulldown and AlphaFold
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
const ABCFOLD_SET = /^abcfold_af3db_[0-9a-f]{8}$/;
const RECORD = /^([0-9a-f]{64})\.json$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const COPIES_AT_ONCE = 6;
const MAX_RECORD_BYTES = 1024 * 1024;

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
    return { key, dir, date: String((set.config && set.config.maxTemplateDate) || ''), env: usable ? env : null };
  } catch (err) {
    return null;
  }
}

const earlier = (day, other) => (DAY.test(String(other)) && other < day ? other : day);

// The day after which a set's templates cannot be: its cut-off, or the day of
// the PDB sequences it searched them in when that is earlier.
function templatesUpTo(set) {
  if (!DAY.test(set.date)) return '';
  const seqres = set.env.databases.find(d => d.role === 'pdb_seqres');
  return earlier(set.date, seqres && seqres.modified);
}

// The day of the PDB sequences on disk now; '' when they cannot be seen.
async function seqresDay(dataDir) {
  for (const file of [path.join(dataDir, 'pdb_seqres', 'pdb_seqres.txt'), path.join(dataDir, 'pdb_seqres.txt')]) {
    const info = await fsp.stat(file).catch(() => null);
    if (info && info.isFile()) return info.mtime.toISOString().slice(0, 10);
  }
  return '';
}

const searchedHere = record => !!record && record.templates === true && record.search === 'database';

async function recordOf(libraryDir, key, sha) {
  return store.readJson(libraryDir, path.join(folderOf(libraryDir, key), 'index', `${sha}.json`)).catch(() => null);
}

// Where the features of proteins not yet in the set `targetKey` can be taken
// from: Map name -> { name, sequence, sha, key }. proteins: { name, sequence,
// length }. Reads folder listings only; nothing is written.
async function find(libraryDir, { dataDir, targetKey, templateDate, proteins }) {
  const found = new Map();
  if (!libraryDir || proteins.length === 0) return found;
  const onDisk = await databasesOnDisk(dataDir);
  if (!onDisk) return found;
  const tag = (SET_KEY.exec(targetKey) || [])[1];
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
  if (own.length + abcfold.length === 0) return found;
  // the software the target was built with; a new set takes what ran last
  const target = await describe(libraryDir, targetKey);
  const latest = own.slice().sort((a, b) => String(b.env.capturedAt).localeCompare(String(a.env.capturedAt)))[0];
  const now = target && target.env ? target.env : latest && latest.env;
  const sameSoftware = own.filter(s => softwareOf(s.env) === softwareOf(now));
  // (ABCFold records no AlphaPulldown: its AlphaFold 3 is what has to match)
  const sameAlphaFold = now ? abcfold.filter(s => s.env.software.alphafold3 === now.software.alphafold3) : [];
  const usable = sameSoftware.filter(s => templatesUpTo(s) && templatesUpTo(s) <= templateDate)
    // the set itself first, then the newest templates
    .sort((a, b) => Number(b.key === targetKey) - Number(a.key === targetKey) || templatesUpTo(b).localeCompare(templatesUpTo(a)));
  const listing = async set => (await files.readdir(libraryDir, path.join(set.dir, 'index')).catch(() => []))
    .map(record => (RECORD.exec(record) || [])[1]).filter(Boolean);
  const sources = async sets => {
    const at = new Map(); // sha -> set key
    for (const set of sets) {
      for (const sha of await listing(set)) if (!at.has(sha) && !unusable.has(`${libraryDir}/${set.key}/${sha}`)) at.set(sha, set.key);
    }
    return at;
  };
  const held = await sources(usable);
  const elsewhere = await sources(sameAlphaFold); // ABCFold's
  const pdb = await seqresDay(dataDir);
  for (const protein of proteins) {
    if (!protein.sequence) continue;
    const sha = shaOf(protein.sequence);
    let key = held.get(sha);
    if (!key && elsewhere.has(sha)) {
      // their sets have no cut-off of their own: each record says when its
      // templates were searched
      const record = await recordOf(libraryDir, elsewhere.get(sha), sha);
      const day = String((record && record.computedAt) || '').slice(0, 10);
      if (searchedHere(record) && DAY.test(day) && earlier(day, pdb) <= templateDate) key = elsewhere.get(sha);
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
  if (!searchedHere(record) || record.sha256 !== item.sha) return false;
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

module.exports = { shaOf, find, copy, adopt, copyingInto };
