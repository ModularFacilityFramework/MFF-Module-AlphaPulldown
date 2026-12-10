const test = require('node:test');
const assert = require('node:assert/strict');
const siteConfig = require('./siteConfig');
const identity = require('./featureSetIdentity');
const paths = require('./libraryPaths');
const library = require('./libraryService');

const OLD = '/data/old/genetic_db';
const NEW = '/data/new/genetic_db';

// A tiny stand-in for the two tables the module reads and writes.
function fakeConn({ sets = [], setting = null } = {}) {
  const db = { sets: sets.map(s => ({ ...s })), setting, queries: [] };
  db.query = async (sql, params = []) => {
    db.queries.push(sql);
    if (/SELECT value FROM alphapulldown_site_settings/.test(sql)) return db.setting === null ? [] : [{ value: db.setting }];
    if (/SELECT data_dir FROM alphapulldown_library_feature_sets/.test(sql)) return db.sets.length ? [{ data_dir: db.sets[db.sets.length - 1].data_dir }] : [];
    if (/INSERT INTO alphapulldown_site_settings/.test(sql)) {
      if (!db.setting) db.setting = params[1];
      return {};
    }
    if (/UPDATE alphapulldown_library_feature_sets SET data_dir/.test(sql)) {
      db.sets.forEach(s => { if (s.data_dir !== params[1]) s.data_dir = params[0]; });
      return {};
    }
    throw new Error(`unexpected query ${sql}`);
  };
  return db;
}

function useFolder(dir) {
  siteConfig.init({ getModuleConfig: () => ({ GENETIC_DB_DIR: dir }) });
  identity.reset();
}

const proteome = { upid: 'UP000005640', release_name: '2026_01', subset: 'all' };
const config = { featureSetTag: 'v1' };
const base = { max_template_date: '2026-12-01', env_name: undefined };

test('a set made with the old folder keeps its name after the folder moves', async () => {
  const before = paths.featureSetKey({
    upid: 'UP000005640', release: '2026_01', subset: 'all', tag: 'v1', format: paths.FEATURE_FORMAT, maxTemplateDate: '2026-12-01', dataDir: OLD
  });
  const conn = fakeConn({ sets: [{ data_dir: OLD, set_key: before }] });
  useFolder(NEW);
  const keyDir = await identity.ensure(conn);
  assert.equal(keyDir, OLD);
  assert.equal(library.setKeyOf(config, proteome, { ...base, data_dir: NEW, key_dir: keyDir }), before);
});

test('the feature set rows are updated to the folder in force, once, and safely repeated', async () => {
  const conn = fakeConn({ sets: [{ data_dir: OLD }, { data_dir: OLD }] });
  useFolder(NEW);
  await identity.ensure(conn);
  assert.deepEqual(conn.sets.map(s => s.data_dir), [NEW, NEW]);
  assert.equal(conn.setting, OLD);
  identity.reset();
  assert.equal(await identity.ensure(conn), OLD);
  assert.deepEqual(conn.sets.map(s => s.data_dir), [NEW, NEW]);
});

test('a site with no set yet keys on the folder it has now, and keeps that when it moves', async () => {
  const conn = fakeConn();
  useFolder(OLD);
  assert.equal(await identity.ensure(conn), OLD);
  useFolder(NEW);
  assert.equal(await identity.ensure(conn), OLD);
});

test('without a stored identity the folder itself is used (same keys as before)', () => {
  const withKeyDir = library.setKeyOf(config, proteome, { ...base, data_dir: OLD, key_dir: OLD });
  assert.equal(library.setKeyOf(config, proteome, { ...base, data_dir: OLD }), withKeyDir);
});

test('nothing is stored while the database folder is not set', async () => {
  const conn = fakeConn();
  useFolder('');
  assert.equal(await identity.ensure(conn), '');
  assert.equal(conn.queries.length, 0);
});
