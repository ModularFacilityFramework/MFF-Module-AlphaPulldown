// The two ways a protein's alignments (MSA) can be made, kept side by side in
// the shared feature store: jackhmmer (what every existing feature was made
// with) and MMseqs2. One store folder per method under features/:
//
//   msa_<tag>_<hash>        jackhmmer (today's folders, nothing moves)
//   mmseqs2_<tag>_<hash>    MMseqs2
//
// Each holds seq_<16 of sha256>_af3_input.json[.xz], index/<sha256>.json,
// provenance/<sha256>.json (how that protein's set was made), set.json and
// .locks/. The claim that one job searches a sequence at a time is a file of
// the store's own .locks, so it is per protein and per method with no more.
// features/msa-stores.json says where each method's store is. A caller names
// the method it wants and gets that set only: there is no fallback to the
// other one. Nothing is switched silently.
const fsp = require('fs').promises;
const path = require('path');
const files = require('./workspaceFiles');
const paths = require('./libraryPaths');
const { httpError } = require('./httpError');

const JACKHMMER = 'jackhmmer';
const MMSEQS2 = 'mmseqs2';
const METHODS = [JACKHMMER, MMSEQS2];
const DEFAULT_METHOD = JACKHMMER;
const LABELS = { [JACKHMMER]: 'jackhmmer', [MMSEQS2]: 'MMseqs2' };
const MARKERS = 'msa-stores.json';
const OLD_MARKER = 'msa-store.json';
const MAX_JSON_BYTES = 256 * 1024;

// The MMseqs2 service does not exist yet: the choice is shown, not available.
// (Set when its address is known and the job side is built.)
const SERVICE_READY = { [JACKHMMER]: true, [MMSEQS2]: false };
const NOT_READY_TEXT = 'not installed yet';

const label = method => LABELS[method] || String(method || '');

// What the screens offer: { id, label, available, reason }.
function choices() {
  return METHODS.map(id => ({ id, label: label(id), available: !!SERVICE_READY[id], reason: SERVICE_READY[id] ? '' : NOT_READY_TEXT }));
}

// The method a request names; none named means the default, never a switch.
function clean(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_METHOD;
  if (!METHODS.includes(value)) throw httpError(400, `The MSA method must be one of: ${METHODS.join(', ')}.`);
  return value;
}

// clean(), and refused when the method cannot be used yet.
function usable(value) {
  const method = clean(value);
  if (!SERVICE_READY[method]) throw httpError(409, `${label(method)} is ${NOT_READY_TEXT}, so it cannot be chosen yet.`);
  return method;
}

// Which method a store folder is for.
function methodOfKey(key) {
  if (/^mmseqs2_/.test(key)) return MMSEQS2;
  return /^msa_/.test(key) ? JACKHMMER : '';
}

async function readJson(libraryDir, file) {
  try {
    return JSON.parse(await files.readFile(libraryDir, file, 'utf8', { maxBytes: MAX_JSON_BYTES }));
  } catch (err) {
    if (err.code === 'ENOENT' || err.outsideWorkspace || err instanceof SyntaxError) return null;
    throw err;
  }
}

// { jackhmmer: 'msa_v1_xxxx', mmseqs2: 'mmseqs2_v1_yyyy' } for the stores that exist.
async function storesOf(libraryDir) {
  const found = {};
  const marker = await readJson(libraryDir, path.join(libraryDir, 'features', MARKERS));
  if (marker && marker.stores && typeof marker.stores === 'object') {
    for (const method of METHODS) {
      const dir = marker.stores[method] && marker.stores[method].dir;
      if (typeof dir === 'string' && paths.STORE_KEY.test(dir) && methodOfKey(dir) === method) found[method] = dir;
    }
  }
  if (!found[JACKHMMER]) {
    const old = await readJson(libraryDir, path.join(libraryDir, 'features', OLD_MARKER));
    if (old && typeof old.dir === 'string' && paths.STORE_KEY.test(old.dir) && methodOfKey(old.dir) === JACKHMMER) found[JACKHMMER] = old.dir;
  }
  return found;
}

const stemOf = sha => `seq_${sha.slice(0, 16)}`;

// When a protein's set was made: the provenance record's date, else the
// feature file's own time (features made before there were records).
async function setOf(libraryDir, key, sha) {
  const dir = paths.featureSetDir(libraryDir, key);
  const method = methodOfKey(key);
  const record = await readJson(libraryDir, path.join(dir, 'provenance', `${sha}.json`));
  if (record && typeof record === 'object' && record.method === method) {
    return { method, store: key, madeAt: typeof record.madeAt === 'string' ? record.madeAt.slice(0, 30) : '', recorded: true };
  }
  for (const ext of ['json.xz', 'json']) {
    const info = await fsp.lstat(path.join(dir, `${stemOf(sha)}_af3_input.${ext}`)).catch(() => null);
    if (info && info.isFile()) return { method, store: key, madeAt: new Date(info.mtimeMs).toISOString(), recorded: false };
  }
  return null;
}

// The sequences a store holds (its index records), kept for a few seconds: lists ask often.
const HELD_FOR_MS = 15000;
const heldCache = new Map();

async function heldIn(libraryDir, key) {
  const id = `${libraryDir}\n${key}`;
  const known = heldCache.get(id);
  if (known && Date.now() - known.at < HELD_FOR_MS) return known.has;
  const names = await files.readdir(libraryDir, path.join(paths.featureSetDir(libraryDir, key), 'index')).catch(() => []);
  const has = new Set(names.map(n => (/^([0-9a-f]{64})\.json$/.exec(n) || [])[1]).filter(Boolean));
  heldCache.set(id, { at: Date.now(), has });
  return has;
}

// For each sequence (sha256) which sets exist: { jackhmmer: {madeAt,...}|null, mmseqs2: ... }.
// A store says it holds a sequence by its index record.
async function setsFor(libraryDir, shas) {
  const stores = await storesOf(libraryDir);
  const result = new Map(shas.map(sha => [sha, { [JACKHMMER]: null, [MMSEQS2]: null }]));
  for (const [method, key] of Object.entries(stores)) {
    const has = await heldIn(libraryDir, key);
    for (const sha of shas) {
      if (has.has(sha)) result.get(sha)[method] = await setOf(libraryDir, key, sha);
    }
  }
  return result;
}

// The same for named proteins: items [{ key, sequence }] -> Map(key -> { jackhmmer: 'when'|null, mmseqs2: 'when'|null }),
// the form the protein lists show ('when' is the ISO time the set was made).
async function setsOfProteins(libraryDir, items) {
  const { shaOf } = require('./featureReuse');
  const shas = items.map(item => (item.sequence ? shaOf(item.sequence) : ''));
  const found = await setsFor(libraryDir, [...new Set(shas.filter(Boolean))]);
  const out = new Map();
  items.forEach((item, at) => {
    const sets = shas[at] ? found.get(shas[at]) : null;
    out.set(item.key, { [JACKHMMER]: sets && sets[JACKHMMER] ? sets[JACKHMMER].madeAt || '' : null, [MMSEQS2]: sets && sets[MMSEQS2] ? sets[MMSEQS2].madeAt || '' : null });
  });
  return out;
}

// What a store holds, by method: { jackhmmer: { key, proteins }, mmseqs2: ... }.
async function countsOf(libraryDir) {
  const stores = await storesOf(libraryDir);
  const out = {};
  for (const [method, key] of Object.entries(stores)) {
    const names = await files.readdir(libraryDir, path.join(paths.featureSetDir(libraryDir, key), 'index')).catch(() => []);
    out[method] = { key, proteins: names.filter(n => /^[0-9a-f]{64}\.json$/.test(n)).length };
  }
  return out;
}

// The record kept with a run: which method it used and which set (store) that is.
const runRecord = (method, store) => ({ method, label: label(method), store: store || '' });

module.exports = {
  JACKHMMER, MMSEQS2, METHODS, DEFAULT_METHOD, MARKERS, NOT_READY_TEXT,
  label, choices, clean, usable, methodOfKey, storesOf, setOf, setsFor, setsOfProteins, countsOf, runRecord
};
