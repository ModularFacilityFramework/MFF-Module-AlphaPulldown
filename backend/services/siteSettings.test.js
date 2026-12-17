const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AF2_FILES, normaliseWeightsDir, checkAf2Weights, ensure, saveAf2WeightsDir } = require('./siteSettings');
const siteConfig = require('./siteConfig');

function folderWith(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'af2w-'));
  fs.mkdirSync(path.join(root, 'params'));
  for (const f of files) fs.writeFileSync(path.join(root, 'params', f), 'x');
  return root;
}

test('a path ending in /params is taken as its parent; relative and odd paths are refused', () => {
  assert.strictEqual(normaliseWeightsDir('/software/genetic_db/params/'), '/software/genetic_db');
  assert.strictEqual(normaliseWeightsDir('/software/af2'), '/software/af2');
  assert.strictEqual(normaliseWeightsDir('software/af2'), '');
  assert.strictEqual(normaliseWeightsDir('/a/../b'), '');
  assert.strictEqual(normaliseWeightsDir('/a b;rm'), '');
});

test('the folder is checked for the five multimer v3 files, on real files', async () => {
  const whole = folderWith(AF2_FILES);
  const monomerOnly = folderWith(['params_model_1.npz', 'params_model_1_ptm.npz']);
  const partial = folderWith(AF2_FILES.slice(0, 3));
  try {
    assert.deepStrictEqual(await checkAf2Weights(whole), { ok: true, problem: '' });
    const bad = await checkAf2Weights(monomerOnly);
    assert.strictEqual(bad.ok, false);
    assert.match(bad.problem, /multimer v3|Multimer v3/i);
    assert.match((await checkAf2Weights(partial)).problem, /missing params_model_4_multimer_v3\.npz, params_model_5_multimer_v3\.npz/);
    assert.strictEqual((await checkAf2Weights('')).ok, false);
  } finally {
    for (const d of [whole, monomerOnly, partial]) fs.rmSync(d, { recursive: true, force: true });
  }
});

// a one-table stand-in for the database connection
function fakeConn() {
  const rows = new Map();
  return {
    rows,
    async query(sql, args) {
      if (/^SELECT name, value/.test(sql)) return [...rows].map(([name, value]) => ({ name, value }));
      if (/^SELECT value/.test(sql)) return rows.has(args[0]) ? [{ value: rows.get(args[0]) }] : [];
      if (/^INSERT/.test(sql)) { rows.set(args[0], args[1]); return { affectedRows: 1 }; }
      throw new Error(`unexpected ${sql}`);
    }
  };
}

test('saving checks the folder, keeps it, and the screen settings then use it; the .env overrides', async () => {
  const dir = folderWith(AF2_FILES);
  const empty = folderWith([]);
  try {
    const conn = fakeConn();
    await ensure(conn);
    assert.match(siteConfig.screenSettings({}).af2WeightsProblem, /not set/);
    assert.match((await saveAf2WeightsDir(conn, empty, 1)).error, /does not hold/);
    assert.strictEqual(conn.rows.size, 0);
    assert.strictEqual((await saveAf2WeightsDir(conn, `${dir}/params`, 1)).dir, dir);
    const site = siteConfig.screenSettings({});
    assert.strictEqual(site.af2WeightsDir, dir);
    assert.strictEqual(site.af2WeightsProblem, '');
    assert.strictEqual(site.af2WeightsFromEnv, false);
    const forced = siteConfig.screenSettings({ AF2_WEIGHTS_DIR: '/from/env' });
    assert.strictEqual(forced.af2WeightsDir, '/from/env');
    assert.strictEqual(forced.af2WeightsFromEnv, true);
    assert.ok((await saveAf2WeightsDir(conn, '', 1)).dir === '');
    assert.match(siteConfig.screenSettings({}).af2WeightsProblem, /not set/);
  } finally {
    siteConfig.setStored({});
    for (const d of [dir, empty]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('the shared folders are saved when they exist, refused when they do not, and clearing one hands it back to the .env', async () => {
  const { saveFolders, describe } = require('./siteSettings');
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'aplib-'));
  const db = fs.mkdtempSync(path.join(os.tmpdir(), 'apdb-'));
  const conn = fakeConn();
  try {
    assert.match((await saveFolders(conn, { libraryDir: `${lib}/missing` }, 1)).error, /not a folder the server can see/);
    assert.match((await saveFolders(conn, { libraryDir: 'relative' }, 1)).error, /absolute path/);
    assert.match((await saveFolders(conn, { libraryDir: lib, geneticDbDir: `${db}/nope` }, 1)).error, /genetic database folder/i);
    assert.strictEqual(conn.rows.size, 0, 'nothing is saved when one is refused');
    assert.deepStrictEqual((await saveFolders(conn, { libraryDir: `${lib}/` }, 1)).saved, ['library_dir']);
    assert.strictEqual(siteConfig.read({ LIBRARY_DIR: '/from/env' }).library.dir, lib);
    const shown = await describe(conn);
    assert.strictEqual(shown.folders.libraryDir.saved, lib);
    await saveFolders(conn, { libraryDir: '' }, 1);
    assert.strictEqual(siteConfig.read({ LIBRARY_DIR: '/from/env' }).library.dir, '/from/env');
    await saveFolders(conn, { geneticDbDir: db }, 1);
    assert.strictEqual(conn.rows.get('genetic_databases_dir'), db);
    assert.strictEqual(conn.rows.get('library_dir'), '', 'a field that is not in the request is left alone');
  } finally {
    siteConfig.setStored({});
    for (const d of [lib, db]) fs.rmSync(d, { recursive: true, force: true });
  }
});
