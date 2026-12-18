// A protein whose sequence already has finished features in another set of the
// shared library is copied into the set that wants it, never searched again.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const express = require('express');
const reuse = require('./featureReuse');
const store = require('./msaStore');
const siteConfig = require('./siteConfig');
const identity = require('./featureSetIdentity');
const paths = require('./libraryPaths');
const library = require('./libraryService');

const CB15 = 'UP000001816_2026_04_all_v1_833b8833';
const NA1000 = 'UP000001364_2026_04_all_v1_2f02414f';
const A = 'MKTAYIAKQRQISFVKSHFSRQ';
const B = 'MGLFDKHLAYRDAYKAIQDVGA';
const C = 'MSTNPKPQRKTKRNTNRRPQDV';

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const featureBody = sequence => JSON.stringify({ dialect: 'alphafold3', version: 4, name: 'x', sequences: [{ protein: { id: 'A', sequence, unpairedMsa: '>query\n'.repeat(2000) } }] }, null, 2);

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apreuse-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'apdb-'));
  fs.writeFileSync(path.join(data, 'uniref90_2022_05.fa'), 'abc');
  fs.writeFileSync(path.join(data, 'mgy_clusters_2022_05.fa'), 'abcd');
  return { root, data };
}

const environment = (more = {}) => ({
  software: { alphapulldown: '2.9.0', alphafold3: '3.0.4' },
  databases: [
    { name: 'uniref90_2022_05.fa', bytes: 3 }, { name: 'mgy_clusters_2022_05.fa', bytes: 4 },
    { name: 'pdb_seqres.txt', bytes: 9, modified: '2026-12-05', role: 'pdb_seqres' }
  ],
  capturedAt: '2026-12-08T13:00:00Z',
  ...more
});

// a set holding features of `proteins` ({ name: sequence })
function makeSet(root, key, proteins, { date = '2026-12-08', env = environment() } = {}) {
  const dir = path.join(root, 'features', key);
  fs.mkdirSync(path.join(dir, 'index'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'set.json'), JSON.stringify({ config: { maxTemplateDate: date } }));
  if (env) fs.writeFileSync(path.join(dir, 'environment.json'), JSON.stringify(env));
  for (const [name, sequence] of Object.entries(proteins)) {
    const file = `${name}_af3_input.json.xz`;
    fs.writeFileSync(path.join(dir, file), execFileSync('xz', ['-zc'], { input: featureBody(sequence) }));
    fs.writeFileSync(path.join(dir, 'index', `${sha(sequence)}.json`), JSON.stringify({ sha256: sha(sequence), length: sequence.length, sequence, file, templates: true, search: 'database' }));
  }
  return dir;
}

const protein = (name, sequence) => ({ name, sequence, length: sequence.length });
const ask = (root, data, proteins) => reuse.find(root, { dataDir: data, targetKey: NA1000, proteins });
const clean = (...dirs) => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true }));

test('a protein is found by its sequence in any set made the same way, and only there', async () => {
  const { root, data } = setup();
  try {
    makeSet(root, CB15, { Q1: A });
    // other software, other databases, another tag, another way of searching
    makeSet(root, 'UP000000625_2026_04_all_v1_11111111', { E1: B }, { env: environment({ software: { alphapulldown: '2.8.0', alphafold3: '3.0.4' }, capturedAt: '2026-01-01' }) });
    makeSet(root, 'UP000000625_2026_04_all_v1_22222222', { E2: B }, { env: environment({ databases: [{ name: 'uniref90_2022_05.fa', bytes: 99 }] }) });
    makeSet(root, 'UP000000625_2026_04_all_v2_33333333', { E3: B });
    makeSet(root, 'abcfold_mmseqs2_922f303a', { E4: B });
    const proteins = [protein('N1', A), protein('N2', B), protein('N3', C)];
    const found = await ask(root, data, proteins);
    assert.deepStrictEqual([...found.values()].map(f => [f.name, f.key]), [['N1', CB15]]);
    // whatever date the set's templates go up to: they can be redone without the MSA
    makeSet(root, NA1000, { N3: C }, { date: '2050-01-01' });
    assert.strictEqual((await reuse.find(root, { dataDir: data, targetKey: CB15, proteins: [protein('Q9', C)] })).get('Q9').key, NA1000);
    // two names, one sequence, in one set
    assert.strictEqual((await ask(root, data, [protein('TWIN', C)])).get('TWIN').key, NA1000);
    // no database to compare with: nothing is taken
    assert.strictEqual((await ask(root, path.join(data, 'nowhere'), proteins)).size, 0);
  } finally {
    clean(root, data);
  }
});

test('what ABCFold searched in the local databases counts too, its MMseqs2 searches do not', async () => {
  const { root, data } = setup();
  try {
    makeSet(root, CB15, { Q1: C });
    const theirs = environment({ software: { alphafold3: '3.0.4', abcfold: '1.1.2' } });
    const add = (key, sequence, record) => {
      const dir = path.join(root, 'features', key);
      fs.mkdirSync(path.join(dir, 'index'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'set.json'), JSON.stringify({ config: { maxTemplateDate: null }, environment: theirs }));
      const file = `seq_${sha(sequence).slice(0, 16)}_af3_input.json.xz`;
      fs.writeFileSync(path.join(dir, file), execFileSync('xz', ['-zc'], { input: featureBody(sequence) }));
      fs.writeFileSync(path.join(dir, 'index', `${sha(sequence)}.json`), JSON.stringify({ sha256: sha(sequence), file, templates: true, search: 'database', computedAt: '2026-12-09T10:00:00Z', ...record }));
    };
    add('abcfold_af3db_0123abcd', A, {});
    add('abcfold_mmseqs2_0123abcd', B, { search: 'mmseqs2' });
    const proteins = [protein('N1', A), protein('N2', B)];
    const found = await ask(root, data, proteins);
    assert.deepStrictEqual([...found.values()].map(f => [f.name, f.key]), [['N1', 'abcfold_af3db_0123abcd']]);
    makeSet(root, NA1000, {}, { env: null });
    assert.deepStrictEqual(await reuse.adopt(root, NA1000, [...found.values()]), []);
    assert.ok(fs.existsSync(path.join(root, 'features', NA1000, 'N1_af3_input.json.xz')));
  } finally {
    clean(root, data);
  }
});

test('a copy goes in under the set\'s own name, keeps its age, replaces nothing, and only when the file holds that sequence', async () => {
  const { root, data } = setup();
  try {
    const from = makeSet(root, CB15, { Q1: A, Q2: B });
    const to = makeSet(root, NA1000, {}, { env: null });
    const old = new Date('2026-12-08T10:00:00Z');
    fs.utimesSync(path.join(from, 'Q1_af3_input.json.xz'), old, old);
    // an index record that points at another protein's features
    fs.writeFileSync(path.join(from, 'index', `${sha(C)}.json`), JSON.stringify({ sha256: sha(C), file: 'Q2_af3_input.json.xz', templates: true, search: 'database' }));
    const found = await ask(root, data, [protein('N1', A), protein('N3', C)]);
    assert.strictEqual(found.size, 2);
    const missed = await reuse.adopt(root, NA1000, [...found.values()]);
    assert.deepStrictEqual(missed.map(m => m.name), ['N3']);
    assert.ok(!fs.existsSync(path.join(to, 'N3_af3_input.json.xz')));
    // found wrong once: not offered again, so it is searched
    assert.deepStrictEqual([...(await ask(root, data, [protein('N3', C)])).keys()], []);
    const made = path.join(to, 'N1_af3_input.json.xz');
    assert.deepStrictEqual(fs.readFileSync(made), fs.readFileSync(path.join(from, 'Q1_af3_input.json.xz')));
    assert.strictEqual(fs.statSync(made).mtime.getTime(), old.getTime());
    assert.strictEqual(fs.statSync(made).mode & 0o7777, 0o644);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(to, 'index', `${sha(A)}.json`), 'utf8')).file, 'N1_af3_input.json.xz');
    assert.deepStrictEqual(fs.readdirSync(to).filter(n => n.startsWith('.new')), []);
    // there already: left as it is
    fs.writeFileSync(made, 'mine');
    await reuse.adopt(root, NA1000, [...found.values()].filter(f => f.name === 'N1'));
    assert.strictEqual(fs.readFileSync(made, 'utf8'), 'mine');
    // a link where the source file should be is not followed
    fs.rmSync(path.join(from, 'Q1_af3_input.json.xz'));
    fs.symlinkSync(path.join(data, 'uniref90_2022_05.fa'), path.join(from, 'Q1_af3_input.json.xz'));
    const again = await reuse.adopt(root, NA1000, [{ ...protein('N4', A), sha: sha(A), key: CB15 }]);
    assert.deepStrictEqual(again.map(m => m.name), ['N4']);
  } finally {
    clean(root, data);
  }
});

test('the page counts what will be reused before the start, and a start copies it and searches only the rest', async () => {
  const { root, data } = setup();
  identity.reset();
  const config = { LIBRARY_DIR: root, GENETIC_DB_DIR: data };
  siteConfig.init({ getModuleConfig: () => config });
  const proteome = { id: 2, upid: 'UP000001364', release_name: '2026_04', subset: 'all', folder: '', organism: 'Caulobacter vibrioides', tax_id: 1, release_date: '', sha256: 'p' };
  const fasta = paths.proteomeFile(root, library.versionOf(proteome));
  fs.mkdirSync(path.dirname(fasta), { recursive: true });
  fs.writeFileSync(fasta, `>tr|N1|N1_X one\n${A}\n>tr|N2|N2_X two\n${B}\n`);
  const sets = [];
  const runs = [];
  const events = [];
  let jobRows = 0;
  const query = async (sql, values) => {
    if (sql.startsWith('SELECT * FROM alphapulldown_library_proteomes')) return [proteome];
    if (sql.startsWith('SELECT * FROM alphapulldown_library_feature_sets')) return sets;
    if (sql.startsWith('INSERT INTO alphapulldown_library_feature_sets')) sets.push({ set_key: values[1], max_template_date: values[4] });
    if (sql.startsWith('INSERT INTO alphapulldown_feature_runs')) { runs.push({ id: 1, status: 'running', set_key: values[1] }); return { insertId: 1 }; }
    if (sql.startsWith('SELECT * FROM alphapulldown_feature_runs')) return runs;
    if (sql.startsWith('INSERT INTO alphapulldown_feature_jobs')) jobRows += 1;
    if (sql.startsWith('SELECT status FROM alphapulldown_feature_runs')) return [{ status: 'running' }];
    if (sql.startsWith('INSERT INTO alphapulldown_feature_events')) events.push(values[3]);
    return [];
  };
  const sent = [];
  const app = express();
  app.use(express.json());
  app.use(require('../routes/featureRunRoutes')({
    pool: { getConnection: async () => ({ query, batch: async () => {}, release: () => {} }) },
    authenticateToken: (req, res, next) => { req.user = { id: 1, role: 'developer' }; next(); },
    requirePage: () => (req, res, next) => next(),
    getModuleConfig: () => config,
    callModule: async () => ({ ok: false }),
    callModuleAsUser: async (...args) => { sent.push(args); return { ok: true, data: { jobId: 5 } }; },
    featureTopUpMs: 0,
    featureRefreshMs: 0
  }));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${server.address().port}/feature-runs`;
  try {
    makeSet(root, CB15, { Q1: A, Q2: B });
    const target = await store.keyFor(data, 'v1');
    assert.match(target, /^msa_v1_[0-9a-f]{8}$/);
    const preview = await (await fetch(`${url}/preview?proteomeId=2&scope=all&templates=2026-12-11`)).json();
    assert.deepStrictEqual([preview.total, preview.done, preview.reused, preview.toDo, preview.jobs, preview.featureSet], [2, 0, 2, 0, 0, target]);
    const started = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proteomeId: 2, scope: 'all', templates: '2026-12-11' }) });
    assert.strictEqual(started.status, 201, await started.clone().text());
    const kept = path.join(root, 'features', target);
    assert.deepStrictEqual(fs.readdirSync(kept).filter(n => n.endsWith('.xz')).sort(), [A, B].map(x => `${store.stemOf(sha(x))}_af3_input.json.xz`).sort());
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, 'features', 'msa-store.json'), 'utf8')).dir, target);
    // no folder is made for the proteome: its features are in the store
    assert.deepStrictEqual(fs.readdirSync(path.join(root, 'features')).filter(n => n.startsWith('UP')), [CB15]);
    assert.deepStrictEqual([jobRows, sent.length], [0, 0]);
    assert.deepStrictEqual(events, ['0 proteins to search, 0 already done, 2 copied from other feature sets']);
    // another date is the same store and the same run: nothing is left to do
    const again = await (await fetch(`${url}/preview?proteomeId=2&scope=all&templates=2026-01-01`)).json();
    assert.deepStrictEqual([again.done, again.reused, again.toDo, again.featureSet], [2, 0, 0, target]);
  } finally {
    server.close();
    siteConfig.init({ getModuleConfig: () => ({}) });
    identity.reset();
    clean(root, data);
  }
});

test('the shared store takes every compatible file once, whatever it was called, and gives it back under a protein\'s name', async () => {
  const { root, data } = setup();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'apwork-'));
  try {
    const cb15 = makeSet(root, CB15, { Q1: A });
    const other = makeSet(root, NA1000, { N1: A, N2: B }, { date: '2050-01-01' });
    // a feature file with no record, and a record that does not say how it was made
    fs.writeFileSync(path.join(cb15, 'Q3_af3_input.json.xz'), execFileSync('xz', ['-zc'], { input: featureBody(C) }));
    fs.writeFileSync(path.join(other, 'index', `${sha(B)}.json`), JSON.stringify({ sha256: sha(B), length: B.length, sequence: B, file: 'N2_af3_input.json.xz' }));
    const made = await store.ensure(root, { dataDir: data, tag: 'v1' });
    const totals = await store.absorbLibrary(root, made.key, { dataDir: data });
    assert.deepStrictEqual([totals.folders, totals.files, totals.added + totals.duplicates, totals.skipped], [2, 4, 4, 0]);
    assert.deepStrictEqual([...(await store.held(root, made.key))].sort(), [sha(A), sha(B), sha(C)].sort());
    assert.strictEqual(fs.readdirSync(made.dir).filter(n => n.endsWith('.xz')).length, 3);
    // nothing is moved, and a second pass copies nothing
    assert.ok(fs.existsSync(path.join(cb15, 'Q1_af3_input.json.xz')));
    assert.strictEqual((await store.absorbLibrary(root, made.key, { dataDir: data })).added, 0);
    const linked = await store.linkInto(work, path.join(work, 'features'), root, made.key, [protein('mine', A), protein('unknown', 'MNOPE')]);
    assert.deepStrictEqual([...linked], ['mine']);
    assert.strictEqual(fs.readlinkSync(path.join(work, 'features', 'mine_af3_input.json.xz')), (await store.fileOf(root, made.key, sha(A))).file);
  } finally {
    clean(root, data, work);
  }
});
