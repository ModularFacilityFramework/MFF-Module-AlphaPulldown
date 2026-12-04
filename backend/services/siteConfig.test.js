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
