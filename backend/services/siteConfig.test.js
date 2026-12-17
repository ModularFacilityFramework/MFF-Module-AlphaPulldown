const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const site = require('./siteConfig');

test('the two folders are read from core config and nothing is guessed', () => {
  const none = site.read({});
  assert.strictEqual(none.library.dir, '');
  assert.strictEqual(none.geneticDb.dir, '');
  assert.match(none.library.problem, /MODULE_ALPHAPULLDOWN_LIBRARY_DIR/);
  assert.match(none.geneticDb.problem, /MODULE_ALPHAPULLDOWN_GENETIC_DB_DIR/);
  const blank = site.read({ LIBRARY_DIR: '  ', GENETIC_DB_DIR: '' });
  assert.ok(!blank.library.dir && !blank.geneticDb.dir);
});

test('a usable value is an absolute plain path; a trailing slash is dropped', () => {
  const ok = site.read({ LIBRARY_DIR: '/data/lib/', GENETIC_DB_DIR: '/data/db' });
  assert.strictEqual(ok.library.dir, '/data/lib');
  assert.strictEqual(ok.geneticDb.dir, '/data/db');
  assert.strictEqual(ok.library.problem, '');
  for (const bad of ['relative/path', '/a/../b', '/a b', '/a;rm -rf', '/']) {
    const r = site.read({ LIBRARY_DIR: bad });
    assert.strictEqual(r.library.dir, '', bad);
    assert.match(r.library.problem, /not usable/);
  }
});

test('no value of this module is baked into the code', () => {
  const dir = path.join(__dirname, '..', '..');
  const hits = [];
  for (const sub of ['backend', 'frontend']) {
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|sql|css)$/.test(e.name) && !/\.test\.js$/.test(e.name) && /\/home\/|genetic_db/.test(fs.readFileSync(p, 'utf8').replace(/MODULE_ALPHAPULLDOWN_GENETIC_DB_DIR|GENETIC_DB_DIR/g, ''))) hits.push(path.relative(dir, p));
    });
    walk(path.join(dir, sub));
  }
  assert.deepStrictEqual(hits, []);
});

test('pdb_seqres is the file in the database folder, or nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-site-'));
  try {
    assert.strictEqual(site.pdbSeqresPath(dir), '');
    fs.mkdirSync(path.join(dir, 'pdb_seqres'));
    fs.writeFileSync(path.join(dir, 'pdb_seqres', 'pdb_seqres.txt'), '>x\nA\n');
    assert.strictEqual(site.pdbSeqresPath(dir), path.join(dir, 'pdb_seqres', 'pdb_seqres.txt'));
    assert.strictEqual(site.pdbSeqresPath(''), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a folder saved in Setup is the one in force; until then the .env value is, and clearing it brings the .env back', () => {
  const env = { LIBRARY_DIR: '/data/env-lib', GENETIC_DB_DIR: '/data/env-db' };
  const before = site.read(env, {});
  assert.strictEqual(before.library.dir, '/data/env-lib');
  assert.strictEqual(before.library.source, 'env');
  const after = site.read(env, { libraryDir: '/data/setup-lib/' });
  assert.strictEqual(after.library.dir, '/data/setup-lib');
  assert.strictEqual(after.library.source, 'setup');
  assert.strictEqual(after.geneticDb.dir, '/data/env-db', 'one saved folder does not touch the other');
  assert.strictEqual(site.read(env, { libraryDir: '' }).library.dir, '/data/env-lib');
  const odd = site.read(env, { libraryDir: '/a b' });
  assert.strictEqual(odd.library.dir, '');
  assert.match(odd.library.problem, /saved in Setup is not usable/);
  const none = site.read({}, {});
  assert.match(none.library.problem, /an administrator sets it in Setup/);
  assert.strictEqual(none.library.source, '');
});

test('the AlphaFold 3 folder follows the same rule', () => {
  site.setStored({ af3WeightsDir: '/data/setup-af3' });
  try {
    const saved = site.screenSettings({ AF3_WEIGHTS_DIR: '/data/env-af3' });
    assert.strictEqual(saved.weightsDir, '/data/setup-af3');
    assert.strictEqual(saved.weightsSource, 'setup');
    site.setStored({});
    const env = site.screenSettings({ AF3_WEIGHTS_DIR: '/data/env-af3' });
    assert.strictEqual(env.weightsDir, '/data/env-af3');
    assert.strictEqual(env.weightsSource, 'env');
  } finally {
    site.setStored({});
  }
});
