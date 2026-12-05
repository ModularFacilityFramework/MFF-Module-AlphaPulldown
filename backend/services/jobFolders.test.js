// Jobs run as other accounts and write where the backend reads: the run
// folder, the project's features and the shared feature sets.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const files = require('./workspaceFiles');
const store = require('./libraryStore');
const plan = require('./msaPlan');
const provenance = require('./provenance');
const slurm = require('./slurmClient');
const { namesWithFeatures } = require('./featureFiles');

const isRefusal = err => err.status === 409 && err.outsideWorkspace === true;

function layout(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-jobs-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'root');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(root);
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.writeFileSync(path.join(outside, 'private.json'), '{"environment":{"host":"private"}}');
  return { base, root, outside };
}

test('a second name for a file elsewhere, and an oversized file, are not read', async t => {
  const { root, outside } = layout(t);
  fs.linkSync(path.join(outside, 'private.json'), path.join(root, 'timings.tsv'));
  await assert.rejects(files.readFile(root, path.join(root, 'timings.tsv'), 'utf8'), isRefusal);
  await assert.rejects(files.writeFile(root, path.join(root, 'timings.tsv'), 'x'), isRefusal);
  assert.match(fs.readFileSync(path.join(outside, 'private.json'), 'utf8'), /private/);
  fs.writeFileSync(path.join(root, 'big'), 'x'.repeat(100));
  await assert.rejects(files.readFile(root, path.join(root, 'big'), 'utf8', { maxBytes: 99 }), isRefusal);
  assert.strictEqual((await files.readFile(root, path.join(root, 'big'), 'utf8', { maxBytes: 100 })).length, 100);
});

test('folders reached through a link are not listed and their modes are not changed', async t => {
  const { root, outside } = layout(t);
  fs.symlinkSync(outside, path.join(root, 'features'));
  await assert.rejects(namesWithFeatures(root, path.join(root, 'features')), isRefusal);
  await assert.rejects(files.chmodDir(root, path.join(root, 'features'), 0o2775), isRefusal);
  assert.strictEqual(fs.statSync(outside).mode & 0o777, 0o700);
});

test('a shared feature set replaced by links gives nothing from outside the library', async t => {
  const { root, outside } = layout(t);
  const key = 'UP000000625_2026_04_all_v1_0123abcd';
  await store.ensureLayout(root);
  const dir = await store.ensureFeatureSet(root, key, { proteome: {}, config: {} });
  assert.strictEqual((await store.readFeatureSet(root, key)).key, key);
  fs.rmSync(path.join(dir, 'set.json'));
  fs.symlinkSync(path.join(outside, 'private.json'), path.join(dir, 'set.json'));
  await assert.rejects(store.readFeatureSet(root, key), isRefusal);
  fs.rmSync(path.join(dir, '.locks'), { recursive: true });
  fs.symlinkSync(outside, path.join(dir, '.locks'));
  await assert.rejects(store.ensureFeatureSet(root, key, { proteome: {}, config: {} }), isRefusal);
  assert.strictEqual(fs.statSync(outside).mode & 0o777, 0o700);
  assert.strictEqual(fs.statSync(root).mode & 0o022, 0, 'only the backend writes at the top of the library');
});

test('only the expected facts are taken from what a job wrote about itself', () => {
  assert.strictEqual(provenance.cleanEnvironment('text'), null);
  const clean = provenance.cleanEnvironment({ host: 'h'.repeat(5000), software: { jax: { a: 1 }, python: '3.11' }, databases: [null, 'x', { name: 'a.fa', bytes: '1', extra: 1 }], other: true });
  assert.strictEqual(clean.host.length, 100);
  assert.deepStrictEqual([clean.software.jax, clean.software.python, clean.other], [null, '3.11', undefined]);
  assert.deepStrictEqual(clean.databases, [{ name: 'a.fa', bytes: null, modified: null }]);
  assert.deepStrictEqual(provenance.cleanEnvironment({}).databases, []);
});

test('a job writes nothing through a link left in a shared set', { skip: process.platform === 'win32' }, t => {
  const { base, outside } = layout(t);
  const [bin, shared, run, features] = ['bin', 'shared', 'run', 'features'].map(n => path.join(base, n));
  [bin, shared, run, path.join(run, 'logs')].forEach(d => fs.mkdirSync(d, { recursive: true }));
  fs.writeFileSync(path.join(bin, 'create_individual_features.py'), '#!/bin/bash\ntouch called\n', { mode: 0o755 });
  const target = path.join(outside, 'private.json');
  fs.symlinkSync(target, path.join(shared, 'P1_af3_input.json.xz'));
  const settings = { env_manager: 'micromamba', env_name: 'e', data_dir: '/data/db', max_template_date: '2050-01-01', msa_cpus_per_task: 1, msa_mem: '1G', msa_time: '1:00:00', msa_array_throttle: 1 };
  const proteins = [{ name: 'P1', length: 10, sequence: 'M'.repeat(10), outDir: shared }];
  const written = plan.buildRunFiles({ slug: 'x', settings, email: '', resources: plan.msaResources(settings, 1), proteins, featuresDir: features, redo: false });
  fs.mkdirSync(path.join(run, 'index'));
  Object.entries(written).forEach(([name, content]) => fs.writeFileSync(path.join(run, name), content));
  const result = spawnSync('bash', ['run_one.sh', '1'], { cwd: run, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.strictEqual(result.status, 1);
  assert.ok(!fs.existsSync(path.join(run, 'called')));
  assert.deepStrictEqual(plan.parseTimings(fs.readFileSync(path.join(run, 'timings.tsv'), 'utf8')).map(r => r.status), ['failed']);
});

test('the precompute service publishes into a shared set without opening anything there', { skip: process.platform === 'win32' }, t => {
  const { base } = layout(t);
  const [bin, set, run] = ['bin', 'set', 'run'].map(n => path.join(base, n));
  [bin, run, path.join(run, 'logs'), path.join(run, 'index'), path.join(set, 'index'), path.join(set, '.locks')].forEach(d => fs.mkdirSync(d, { recursive: true }));
  fs.writeFileSync(path.join(bin, 'create_individual_features.py'), [
    '#!/bin/bash',
    // eslint-disable-next-line no-template-curly-in-string
    'for a in "$@"; do case "$a" in --output_dir=*) out="${a#--output_dir=}";; esac; done',
    'echo features > "$out/P1_af3_input.json.xz"',
    ''
  ].join('\n'), { mode: 0o755 });
  const settings = { env_manager: 'micromamba', env_name: 'e', data_dir: '/data/db', max_template_date: '2050-01-01', msa_cpus_per_task: 1, msa_mem: '1G', msa_time: '1:00:00', msa_array_throttle: 1 };
  const proteins = [{ name: 'P1', length: 3, sequence: 'MKT', outDir: set }];
  const written = plan.buildRunFiles({ slug: 'x', settings, email: '', resources: plan.msaResources(settings, 1), proteins, featuresDir: '', redo: false, service: true });
  Object.entries(written).forEach(([name, content]) => fs.writeFileSync(path.join(run, name), content));
  const check = written['submit.sh'].split('\n');
  const preflight = check.slice(check.findIndex(l => l.startsWith('for set in')), check.findIndex(l => l.startsWith('# Record the software'))).join('\n');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  assert.strictEqual(spawnSync('bash', ['-c', preflight], { cwd: run, env }).status, 0);
  const result = spawnSync('bash', ['run_one.sh', '1'], { cwd: run, env });
  assert.strictEqual(result.status, 0, String(result.stderr));
  assert.strictEqual(fs.readFileSync(path.join(set, 'P1_af3_input.json.xz'), 'utf8'), 'features\n');
  assert.strictEqual(fs.statSync(path.join(set, 'P1_af3_input.json.xz')).mode & 0o777, 0o644);
  assert.strictEqual(fs.readdirSync(path.join(set, 'index')).length, 1);
  assert.deepStrictEqual(fs.readdirSync(path.join(set, '.locks')), []);
  // a link where the set was: refused before any search
  fs.renameSync(set, `${set}.real`);
  fs.symlinkSync(`${set}.real`, set);
  assert.strictEqual(spawnSync('bash', ['-c', preflight], { cwd: run, env }).status, 4);
});

test('the environment capture records into a set, and not through a link', { skip: spawnSync('python3', ['--version']).status !== 0 }, t => {
  const { base, outside } = layout(t);
  const site = path.join(base, 'site', 'alphapulldown-1.0.dist-info');
  const set = path.join(base, 'set');
  fs.mkdirSync(site, { recursive: true });
  fs.mkdirSync(path.join(set, '.locks'), { recursive: true });
  fs.writeFileSync(path.join(site, 'METADATA'), 'Metadata-Version: 2.1\nName: alphapulldown\nVersion: 1.0\n');
  fs.writeFileSync(path.join(set, 'set.json'), '{"key":"k","environment":null}');
  fs.writeFileSync(path.join(base, 'capture_env.py'), provenance.CAPTURE_SCRIPT);
  const capture = () => spawnSync('python3', ['capture_env.py', 'environment.json', base, '-', set], { cwd: base, env: { ...process.env, PYTHONPATH: path.join(base, 'site') } });
  fs.symlinkSync(path.join(outside, 'private.json'), path.join(set, 'set.json.tmp'));
  fs.mkdirSync(path.join(base, 'pdb_seqres'));
  fs.writeFileSync(path.join(base, 'uniref90_2022_05.fa'), 'ab');
  fs.writeFileSync(path.join(base, 'pdb_seqres', 'pdb_seqres.txt'), 'abc');
  fs.writeFileSync(path.join(base, 'pdb_2022_09_28_mmcif_files.tar'), 'abcd');
  const first = capture();
  assert.strictEqual(first.status, 0, String(first.stderr));
  // the MSA fingerprint both modules that share features/ compute: the
  // sequence databases only, never the template files
  const text = '{"search":"database","alphafold3":null,"databases":[["uniref90_2022_05.fa",2]]}';
  const fingerprint = require('crypto').createHash('sha256').update(text).digest('hex');
  const recorded = provenance.cleanEnvironment(JSON.parse(fs.readFileSync(path.join(set, 'environment.json'), 'utf8')));
  assert.strictEqual(recorded.msaFingerprint, fingerprint);
  assert.strictEqual(recorded.msaFingerprintRule, 2);
  assert.strictEqual(recorded.databases.find(d => d.name.endsWith('.tar')).role, 'templates');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(set, 'environment.json'), 'utf8')).software.alphapulldown, '1.0');
  assert.strictEqual(fs.statSync(path.join(set, 'environment.json')).mode & 0o777, 0o644);
  assert.strictEqual(capture().status, 0, 'the same environment passes again');
  fs.writeFileSync(path.join(base, 'pdb_seqres', 'pdb_seqres.txt'), 'abcdef');
  fs.writeFileSync(path.join(base, 'pdb_2022_09_28_mmcif_files.tar'), 'abcdefgh');
  assert.strictEqual(capture().status, 0, 'newer template files do not stop a job');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(base, 'environment.json'), 'utf8')).msaFingerprint, fingerprint);
  // a record written before: the template archive has no role there
  const older = JSON.parse(fs.readFileSync(path.join(set, 'environment.json'), 'utf8'));
  older.databases.forEach(d => { delete d.role; });
  delete older.msaFingerprintRule;
  fs.writeFileSync(path.join(set, 'environment.json'), JSON.stringify(older));
  assert.strictEqual(capture().status, 0, 'an older record is judged by its sequence databases');
  fs.writeFileSync(path.join(base, 'uniref90_2022_05.fa'), 'abz');
  const changed = capture();
  assert.strictEqual(changed.status, 3, 'another sequence database does');
  assert.match(String(changed.stderr), /uniref90_2022_05.fa \(3 bytes\)/);
  fs.writeFileSync(path.join(base, 'uniref90_2022_05.fa'), 'ab');
  assert.match(fs.readFileSync(path.join(outside, 'private.json'), 'utf8'), /private/);
  fs.rmSync(path.join(set, '.locks', 'set.lock'));
  fs.symlinkSync(path.join(outside, 'made-by-lock'), path.join(set, '.locks', 'set.lock'));
  assert.notStrictEqual(capture().status, 0);
  assert.ok(!fs.existsSync(path.join(outside, 'made-by-lock')));
});

test('a refused job shows the message the Slurm module sent, unchanged', async () => {
  const message = 'This account may not run jobs.\n    Ask staff.';
  const core = answer => ({ callModule: async () => answer });
  const refused = await slurm.submitJob(core({ ok: false, status: 403, error: 'Not allowed', data: { reason: 'account_not_allowed', message } }), 't', { workDir: '/w', jobName: 'j' });
  assert.strictEqual(slurm.refusalText(refused), message);
  const bare = await slurm.submitJob(core({ ok: false, status: 403, error: 'No Slurm access', data: null }), 't', { workDir: '/w', jobName: 'j' });
  assert.match(slurm.refusalText(bare), /not a registered Slurm user/);
});

test('a job that may be queued is told apart from a refused one', async () => {
  const submit = answer => slurm.submitJob({ callModule: async () => answer }, 't', { workDir: '/w', jobName: 'j' });
  assert.strictEqual((await submit({ ok: false, status: 409, error: 'x', data: { reason: 'slurm_timeout', message: 'x' } })).mayBeQueued, true);
  assert.strictEqual((await submit({ ok: false, status: 0, error: 'timeout', data: null })).mayBeQueued, true);
  assert.strictEqual((await submit({ ok: false, status: 403, error: 'x', data: { reason: 'account_not_allowed' } })).mayBeQueued, false);
  assert.strictEqual((await submit({ ok: false, status: 503, error: 'x', data: { reason: 'launcher_unavailable' } })).mayBeQueued, false);
});

test('redoing templates replaces only an older file, and keeps it when nothing was redone', t => {
  const { base } = layout(t);
  const set = path.join(base, 'set');
  const run = path.join(base, 'run');
  const bin = path.join(base, 'bin');
  for (const dir of [path.join(set, 'index'), path.join(set, '.locks'), path.join(run, 'logs'), bin]) fs.mkdirSync(dir, { recursive: true });
  // stands in for `python redo_templates.py`: $REDO says what it does
  fs.writeFileSync(path.join(bin, 'python'), [
    '#!/bin/bash',
    // eslint-disable-next-line no-template-curly-in-string
    'for a in "$@"; do case "$a" in --output_dir=*) out="${a#--output_dir=}";; esac; done',
    'echo "$*" >> args.txt',
    '[ "$REDO" = no ] || echo redone > "$out/$(sed -n 1p msa_names.txt)_af3_input.json.xz"',
    ''
  ].join('\n'), { mode: 0o755 });
  const settings = { env_manager: 'micromamba', env_name: 'e', data_dir: '/data/db', max_template_date: '2050-01-01', msa_cpus_per_task: 1, msa_mem: '1G', msa_time: '1:00:00', msa_array_throttle: 1 };
  const since = Math.floor(Date.now() / 1000) - 100;
  const written = plan.buildRunFiles({
    slug: 'x', settings, email: '', resources: plan.msaResources(settings, 1), proteins: [{ name: 'P1', length: 3, sequence: 'MKT', outDir: set }],
    featuresDir: '', redo: false, service: true, templatesSince: since
  });
  assert.ok(written['redo_templates.py'].includes('_af3_chain_without_templates'));
  assert.ok(!Object.keys(written).some(name => name.startsWith('index/')));
  Object.entries(written).forEach(([name, content]) => fs.writeFileSync(path.join(run, name), content));
  const file = path.join(set, 'P1_af3_input.json.xz');
  const redo = (how = 'yes') => spawnSync('bash', ['run_one.sh', '1'], { cwd: run, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, REDO: how } }).status;
  const old = () => {
    fs.writeFileSync(file, 'old\n');
    fs.utimesSync(file, new Date((since - 1000) * 1000), new Date((since - 1000) * 1000));
  };

  assert.notStrictEqual(redo(), 0, 'no features to redo');
  old();
  assert.notStrictEqual(redo('no'), 0);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'old\n');
  assert.match(fs.readFileSync(path.join(run, 'logs', '1.log'), 'utf8'), /old features were kept/);

  assert.strictEqual(redo(), 0);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'redone\n');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o644);
  assert.deepStrictEqual(fs.readdirSync(set).sort(), ['.locks', 'P1_af3_input.json.xz', 'index']);
  assert.match(fs.readFileSync(path.join(run, 'args.txt'), 'utf8'), /redo_templates\.py .*--skip_existing=True --keep_msas=True/);
  // done since: not searched again
  const calls = fs.readFileSync(path.join(run, 'args.txt'), 'utf8');
  assert.strictEqual(redo(), 0);
  assert.strictEqual(fs.readFileSync(path.join(run, 'args.txt'), 'utf8'), calls);
  assert.match(fs.readFileSync(path.join(run, 'timings.tsv'), 'utf8').trim().split('\n').pop(), /skipped/);
});
