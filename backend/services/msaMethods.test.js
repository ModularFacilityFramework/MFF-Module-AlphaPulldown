const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const methods = require('./msaMethods');
const plan = require('./msaPlan');
const paths = require('./libraryPaths');

const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);

function library() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apmethods-'));
  const features = path.join(dir, 'features');
  const store = path.join(features, 'msa_v1_0123abcd');
  fs.mkdirSync(path.join(store, 'index'), { recursive: true });
  fs.mkdirSync(path.join(store, 'provenance'), { recursive: true });
  fs.writeFileSync(path.join(features, 'msa-store.json'), JSON.stringify({ dir: 'msa_v1_0123abcd' }));
  return { dir, store };
}

test('the method is jackhmmer unless one is named, a wrong name is refused, and MMseqs2 cannot be used yet', () => {
  assert.equal(methods.clean(undefined), 'jackhmmer');
  assert.equal(methods.clean(''), 'jackhmmer');
  assert.equal(methods.clean('mmseqs2'), 'mmseqs2');
  assert.throws(() => methods.clean('blast'), err => err.status === 400);
  assert.equal(methods.usable('jackhmmer'), 'jackhmmer');
  assert.throws(() => methods.usable('mmseqs2'), err => err.status === 409 && /not installed yet/.test(err.message));
  const choices = methods.choices();
  assert.deepEqual(choices.map(c => [c.id, c.available]), [['jackhmmer', true], ['mmseqs2', false]]);
  assert.equal(choices[1].reason, 'not installed yet');
});

test('one store folder for each method, told apart by its name', () => {
  assert.equal(methods.methodOfKey('msa_v1_0123abcd'), 'jackhmmer');
  assert.equal(methods.methodOfKey('mmseqs2_v1_0123abcd'), 'mmseqs2');
  assert.ok(paths.STORE_KEY.test('mmseqs2_v1_0123abcd'));
  assert.ok(paths.STORE_KEY.test('msa_v1_0123abcd'));
  assert.ok(!paths.STORE_KEY.test('other_v1_0123abcd'));
});

test('which sets a sequence has, with their dates: a record says when, an older feature is read as jackhmmer from its file', async () => {
  const { dir, store } = library();
  try {
    fs.writeFileSync(path.join(store, 'index', `${SHA}.json`), '{}');
    fs.writeFileSync(path.join(store, `seq_${SHA.slice(0, 16)}_af3_input.json.xz`), 'x');
    fs.writeFileSync(path.join(store, 'index', `${SHA2}.json`), '{}');
    fs.writeFileSync(path.join(store, `seq_${SHA2.slice(0, 16)}_af3_input.json.xz`), 'x');
    fs.writeFileSync(path.join(store, 'provenance', `${SHA2}.json`), JSON.stringify({ schema: 1, method: 'jackhmmer', madeAt: '2026-12-01T10:00:00Z' }));
    const sets = await methods.setsFor(dir, [SHA, SHA2, 'c'.repeat(64)]);
    assert.equal(sets.get(SHA).jackhmmer.recorded, false);
    assert.ok(sets.get(SHA).jackhmmer.madeAt);
    assert.equal(sets.get(SHA).mmseqs2, null);
    assert.equal(sets.get(SHA2).jackhmmer.madeAt, '2026-12-01T10:00:00Z');
    assert.equal(sets.get(SHA2).jackhmmer.recorded, true);
    assert.deepEqual(sets.get('c'.repeat(64)), { jackhmmer: null, mmseqs2: null });
    assert.deepEqual(await methods.countsOf(dir), { jackhmmer: { key: 'msa_v1_0123abcd', proteins: 2 } });
    // the MMseqs2 store sits beside it and its sets are listed apart
    const other = path.join(dir, 'features', 'mmseqs2_v1_89abcdef');
    fs.mkdirSync(path.join(other, 'index'), { recursive: true });
    fs.writeFileSync(path.join(other, 'index', `${SHA}.json`), '{}');
    fs.writeFileSync(path.join(other, `seq_${SHA.slice(0, 16)}_af3_input.json.xz`), 'x');
    fs.writeFileSync(path.join(dir, 'features', 'msa-stores.json'), JSON.stringify({ schema: 2, stores: { jackhmmer: { dir: 'msa_v1_0123abcd' }, mmseqs2: { dir: 'mmseqs2_v1_89abcdef' } } }));
    const both = await methods.setsFor(dir, [SHA]);
    assert.ok(both.get(SHA).jackhmmer && both.get(SHA).mmseqs2);
    assert.equal(both.get(SHA).mmseqs2.store, 'mmseqs2_v1_89abcdef');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a job writes the provenance of the protein it searched, before its index record, and never replaces one', () => {
  const script = plan.buildRunOneScript({ data_dir: '/d', msa_time: '10:00:00' }, { featuresDir: '/f', redo: false, origin: { method: 'jackhmmer', kind: 'msa-run', runId: 5, userId: 7 } });
  const start = script.indexOf('provenance_record() {');
  const end = script.indexOf('\nindex_record() {');
  assert.ok(start > 0 && end > start);
  assert.ok(script.indexOf('provenance_record "$sha"') < script.indexOf('publish "work/index-$i.json"'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approv-'));
  try {
    const out = path.join(dir, 'msa_v1_0123abcd');
    fs.mkdirSync(path.join(out, 'provenance'), { recursive: true });
    fs.writeFileSync(path.join(out, 'environment.json'), JSON.stringify({ software: { alphapulldown: '2.0', alphafold3: '3.0' }, databases: [{ name: 'uniref90.fa', bytes: 5, modified: '2022-05-01' }, { name: 'tpl', role: 'templates' }], msaFingerprint: 'f'.repeat(64) }));
    const body = `${script.slice(start, end)}\nmine() { true; }\npublish() { cp -- "$1" "$2"; }\nprovenance_record "${SHA}" "seq_x_af3_input.json.xz"\nprovenance_record "${SHA}" "again"\n`;
    execFileSync('bash', ['-c', body], { cwd: dir, env: { ...process.env, out, len: '120', i: '1', SLURM_JOB_ID: '4242' } });
    const record = JSON.parse(fs.readFileSync(path.join(out, 'provenance', `${SHA}.json`), 'utf8'));
    assert.equal(record.method, 'jackhmmer');
    assert.equal(record.sha256, SHA);
    assert.equal(record.length, 120);
    assert.equal(record.file, 'seq_x_af3_input.json.xz');
    assert.equal(record.store, 'msa_v1_0123abcd');
    assert.deepEqual(record.madeBy, { module: 'alphapulldown', userId: 7, slurmJobId: 4242, run: { kind: 'msa-run', id: 5 } });
    assert.equal(record.tool.software.alphafold3, '3.0');
    assert.deepEqual(record.databases.map(d => d.name), ['uniref90.fa']);
    assert.match(record.madeAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the protein lists get each protein\'s sets by its sequence, with the date of each', async () => {
  const { dir, store } = library();
  const { shaOf } = require('./featureReuse');
  try {
    const sequence = 'MKTAYIAKQR';
    const sha = shaOf(sequence);
    fs.writeFileSync(path.join(store, 'index', `${sha}.json`), '{}');
    fs.writeFileSync(path.join(store, 'provenance', `${sha}.json`), JSON.stringify({ schema: 1, method: 'jackhmmer', madeAt: '2026-12-05T08:00:00Z' }));
    const sets = await methods.setsOfProteins(dir, [{ key: 'P1', sequence }, { key: 'P2', sequence: 'MMMM' }, { key: 'P3', sequence: '' }]);
    assert.deepEqual(sets.get('P1'), { jackhmmer: '2026-12-05T08:00:00Z', mmseqs2: null });
    assert.deepEqual(sets.get('P2'), { jackhmmer: null, mmseqs2: null });
    assert.deepEqual(sets.get('P3'), { jackhmmer: null, mmseqs2: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
