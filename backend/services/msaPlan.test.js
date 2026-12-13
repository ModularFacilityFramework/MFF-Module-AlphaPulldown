/* eslint-disable no-template-curly-in-string -- shell snippets are written as plain strings */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const plan = require('./msaPlan');

const SETTINGS = {
  env_manager: 'micromamba',
  env_name: 'alphafold3_alphapulldown',
  data_dir: '/data/db',
  pdb_seqres_path: '/data/db/pdb_seqres/pdb_seqres.txt',
  max_template_date: '2050-01-01',
  msa_partition: 'cpu',
  msa_cpus_per_task: 8,
  msa_mem: '64G',
  msa_time: '10:00:00',
  msa_array_throttle: 4,
  slurm_mail_type: 'END,FAIL'
};

test('slurm times parse and format in both directions', () => {
  assert.strictEqual(plan.parseSlurmTime('10:00:00'), 36000);
  assert.strictEqual(plan.parseSlurmTime('90'), 5400);
  assert.strictEqual(plan.parseSlurmTime('5:30'), 330);
  assert.strictEqual(plan.parseSlurmTime('1-12'), 129600);
  assert.strictEqual(plan.parseSlurmTime('1-02:03:04'), 93784);
  assert.strictEqual(plan.parseSlurmTime('nonsense'), null);
  assert.strictEqual(plan.formatSlurmTime(36000), '10:00:00');
  assert.strictEqual(plan.formatSlurmTime(93784), '1-02:03:04');
  assert.strictEqual(plan.formatSlurmTime(59.2), '00:01:00');
});

test('memory strings become megabytes', () => {
  assert.strictEqual(plan.parseMemMB('64G'), 65536);
  assert.strictEqual(plan.parseMemMB('512M'), 512);
  assert.strictEqual(plan.parseMemMB('2T'), 2097152);
  assert.strictEqual(plan.parseMemMB('2048'), 2048);
  assert.strictEqual(plan.parseMemMB('2048K'), 2);
  assert.strictEqual(plan.parseMemMB('x'), null);
});

test('the allocation holds one slot per protein searched at once, time scales with rounds', () => {
  const r = plan.msaResources(SETTINGS, 10);
  assert.strictEqual(r.parallel, 4);
  assert.strictEqual(r.rounds, 3);
  assert.strictEqual(r.cpus, 32);
  assert.strictEqual(r.mem, '262144M');
  assert.strictEqual(r.timeSeconds, 3 * 36000);
  assert.strictEqual(r.time, '1-06:00:00');
});

test('fewer proteins than slots only asks for what is needed', () => {
  const r = plan.msaResources(SETTINGS, 2);
  assert.deepStrictEqual([r.parallel, r.rounds, r.cpus], [2, 1, 16]);
  assert.strictEqual(plan.msaResources(SETTINGS, 0).parallel, 1);
});

test('a run needs a database directory', () => {
  assert.strictEqual(plan.msaProblems(SETTINGS).length, 0);
  assert.strictEqual(plan.msaProblems({ ...SETTINGS, data_dir: '' }).length, 1);
});

test('proteins are unique by name; a name with two sequences is a conflict', () => {
  const rows = [
    { name: 'A', length: 3, sequence: 'AAA' }, { name: 'B', length: 3, sequence: 'CCC' },
    { name: 'A', length: 3, sequence: 'AAA' }, { name: 'B', length: 3, sequence: 'DDD' }
  ];
  const { proteins, conflicts } = plan.uniqueProteins(rows);
  assert.deepStrictEqual(proteins.map(p => p.name), ['A', 'B']);
  assert.deepStrictEqual(conflicts, ['B']);
});

test('a protein picked from a library proteome keeps the proteome it came from', () => {
  const rows = [
    { name: 'A', length: 3, sequence: 'AAA', proteome_id: null },
    { name: 'A', length: 3, sequence: 'AAA', proteome_id: 7 },
    { name: 'B', length: 3, sequence: 'CCC', proteome_id: 8 },
    { name: 'C', length: 3, sequence: 'GGG' }
  ];
  assert.deepStrictEqual(plan.uniqueProteins(rows).proteins.map(p => p.proteomeId), [7, 8, null]);
});

test('feature file names: plain and compressed AlphaFold 3 features, nothing else', () => {
  assert.strictEqual(plan.featureNameOf('P12345_af3_input.json.xz'), 'P12345');
  assert.strictEqual(plan.featureNameOf('P12345_af3_input.json'), 'P12345');
  assert.strictEqual(plan.featureNameOf('P12345.pkl'), null);
  assert.strictEqual(plan.featureNameOf('set.json'), null);
});

test('timings: bad lines are ignored, a retry keeps its last line', () => {
  const text = [
    '1\t300\t120\t0\tok', 'garbage', '2\t200\t0\t0\tskipped', '3\t400\t50\t1\tfailed',
    '3\t400\t80\t0\tok', '4\t100\t-5\t0\tok', '5\t100\t10\t137\toom', '6\t100\t10\t0\tweird', ''
  ].join('\n');
  const timings = plan.parseTimings(text);
  assert.deepStrictEqual(timings.map(t => [t.index, t.status]), [[1, 'ok'], [2, 'skipped'], [3, 'ok'], [5, 'oom']]);
  assert.deepStrictEqual(plan.progressOf(timings), { searched: 2, skipped: 1, failed: 1 });
});

test('skipped proteins give no speed sample, failures do', () => {
  const timings = plan.parseTimings('1\t300\t120\t0\tok\n2\t200\t0\t0\tskipped\n3\t100\t10\t137\toom\n');
  const samples = plan.samplesFromTimings(timings, { method: 'local', hardware: 'cpu/8cpu' });
  assert.deepStrictEqual(samples.map(s => [s.lenA, s.outcome, s.runSeconds]), [[300, 'ok', 120], [100, 'oom', 10]]);
  assert.ok(samples.every(s => s.stage === 'msa' && s.method === 'local'));
});

test('terminal states are recognised however Slurm words them', () => {
  ['COMPLETED', 'CANCELLED by 1000', 'CANCELLED+', 'TIMEOUT', 'OUT_OF_MEMORY'].forEach(s => assert.ok(plan.isTerminalState(s), s));
  ['PENDING', 'RUNNING', 'COMPLETING', '', undefined].forEach(s => assert.ok(!plan.isTerminalState(s), String(s)));
});

test('shell quoting survives a quote and refuses a newline', () => {
  assert.strictEqual(plan.shellQuote('/a b/c'), '\'/a b/c\'');
  assert.strictEqual(plan.shellQuote('/it\'s'), '\'/it\'\\\'\'s\'');
  assert.throws(() => plan.shellQuote('/a\nb'));
});

test('the submit script carries the resources, the activation and the xargs loop', () => {
  const resources = plan.msaResources(SETTINGS, 10);
  const script = plan.buildSubmitScript({ slug: 'ap-msa-P3', settings: SETTINGS, email: 'a@b.org', resources, count: 10 });
  assert.match(script, /^#!\/bin\/bash\n/);
  assert.match(script, /#SBATCH --job-name=ap-msa-P3/);
  assert.match(script, /#SBATCH --partition=cpu/);
  assert.match(script, /#SBATCH --cpus-per-task=32/);
  assert.match(script, /#SBATCH --time=1-06:00:00/);
  assert.match(script, /#SBATCH --mail-user=a@b.org/);
  assert.match(script, /micromamba activate alphafold3_alphapulldown/);
  assert.match(script, /python capture_env\.py environment\.json '\/data\/db' '\/data\/db\/pdb_seqres\/pdb_seqres\.txt' \$\(cat sets\.txt\)/);
  assert.ok(script.indexOf('capture_env.py') < script.indexOf('xargs'), 'the environment is checked before anything is searched');
  assert.match(script, /seq 1 10 \| xargs -P 4 -n 1 bash -c 'bash \.\/run_one\.sh "\$1" \|\| exit 1' run_one/);
  assert.ok(!/set -e/.test(script));
  const bare = plan.buildSubmitScript({ slug: 's', settings: { ...SETTINGS, msa_partition: '', env_manager: 'conda' }, resources, count: 10 });
  assert.ok(!bare.includes('--partition') && !bare.includes('--mail-user'));
  assert.match(bare, /conda activate alphafold3_alphapulldown/);
});

test('the environment is set up without an interactive shell', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msa-env-'));
  try {
    // a stand-in for micromamba: its hook defines the shell function
    const program = path.join(dir, 'micromamba');
    fs.writeFileSync(program, [
      '#!/bin/sh',
      'echo \'micromamba() { echo "activated $2 root=$MAMBA_ROOT_PREFIX ps=$PS1"; }\'',
      ''
    ].join('\n'), { mode: 0o755 });
    const run = (settings, env) => {
      const script = ['set -uo pipefail', ...plan.activationLines({ ...SETTINGS, ...settings }), ''].join('\n');
      // (stdin ignored, as in a batch job)
      return spawnSync('bash', ['-c', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin', HOME: dir, AP_ENV_RETRY_SLEEP: '0', ...env } });
    };
    // the site's setting
    const set = run({ mamba_exe: program, mamba_root: dir }, {});
    assert.strictEqual(set.status, 0, set.stderr);
    assert.strictEqual(set.stdout, `activated alphafold3_alphapulldown root=${dir} ps=\n`);
    assert.strictEqual(set.stderr, '');
    // else where the server's shell setup says it is, without its warnings
    fs.writeFileSync(path.join(dir, '.bashrc'), `echo noise\nexport MAMBA_EXE=${program}\nexport MAMBA_ROOT_PREFIX=${dir}/root\n`);
    const asked = run({}, {});
    assert.strictEqual(asked.status, 0, asked.stderr);
    assert.ok(asked.stdout.startsWith('activated alphafold3_alphapulldown root='), asked.stdout);
    assert.ok(!/job control|process group|noise/.test(asked.stdout + asked.stderr));
    // not found at all: said, and nothing goes on
    const missing = run({ mamba_exe: path.join(dir, 'gone'), mamba_root: dir }, {});
    assert.strictEqual(missing.status, 7);
    assert.match(missing.stderr, /^Stopped before searching: micromamba was not found/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only one plain address goes into the submit script', () => {
  const resources = plan.msaResources(SETTINGS, 3);
  const build = email => plan.buildSubmitScript({ slug: 's', settings: SETTINGS, email, resources, count: 3 });
  assert.match(build('first.o\'last+x@sub.example.ac.uk'), /#SBATCH --mail-user=first\.o'last\+x@sub\.example\.ac\.uk\n/);
  for (const bad of ['a@b.org\ntouch /tmp/x', 'a@b.org\r', 'a@b.org touch', 'a@b.org,c@d.org', '$(id)@b.org', 'not an address']) {
    const script = build(bad);
    assert.ok(!script.includes('--mail-user') && !script.includes('--mail-type') && !script.includes('touch') && !script.includes('$(id)'), JSON.stringify(bad));
  }
});

test('the per-protein command is AlphaPulldown\'s AlphaFold 3 data pipeline against the local databases', () => {
  const script = plan.buildRunOneScript(SETTINGS, { featuresDir: '/ws/P1/features', redo: false });
  assert.match(script, /create_individual_features\.py --data_pipeline=alphafold3 --fasta_paths=msa_input\.fasta --output_dir="\$dest" --data_dir='\/data\/db'/);
  assert.match(script, /--compress_features=True --seq_index="\$i" --pdb_seqres_database_path='\/data\/db\/pdb_seqres\/pdb_seqres\.txt' --skip_existing=True/);
  assert.ok(!script.includes('mmseqs'), 'the AlphaFold 3 pipeline has no MMseqs2 mode');
  const redo = plan.buildRunOneScript({ ...SETTINGS, pdb_seqres_path: '' }, { featuresDir: '/ws/P1/features', redo: true });
  assert.ok(!redo.includes('--skip_existing') && !redo.includes('pdb_seqres_database_path'));
  assert.match(redo, /^redo=1$/m);
});

test('shared features are listed as targets and sets; own features are not', () => {
  const settings = SETTINGS;
  const files = plan.buildRunFiles({
    slug: 'x', settings, email: '', resources: plan.msaResources(settings, 2), featuresDir: '/ws/P1/features', redo: false,
    proteins: [{ name: 'A', length: 3, sequence: 'AAA', outDir: '/lib/features/S1' }, { name: 'B', length: 3, sequence: 'CCC' }, { name: 'C', length: 3, sequence: 'GGG', outDir: '/lib/features/S1' }]
  });
  assert.strictEqual(files['msa_targets.txt'], '/lib/features/S1\n/ws/P1/features\n/lib/features/S1\n');
  assert.strictEqual(files['sets.txt'], '/lib/features/S1\n');
  assert.match(files['capture_env.py'], /fcntl\.flock/);
});

test('both scripts are valid bash', () => {
  const resources = plan.msaResources(SETTINGS, 3);
  const files = plan.buildRunFiles({
    slug: 'x', settings: SETTINGS, email: '', resources, featuresDir: '/ws/it\'s here/features', redo: false,
    proteins: [{ name: 'A', length: 10, sequence: 'A'.repeat(10) }]
  });
  ['submit.sh', 'run_one.sh'].forEach(name => {
    const result = spawnSync('bash', ['-n'], { input: files[name] });
    assert.strictEqual(result.status, 0, `${name}: ${result.stderr}`);
  });
});

// Runs the generated scripts for real, with a stand-in for AlphaPulldown on
// PATH: it "searches" for a moment, writes <name>_af3_input.json.xz, fails for one protein
// and is killed (137) for another.
test('run_one.sh and the xargs loop: timings, skip, failure and parallelism', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msa-plan-'));
  try {
    const bin = path.join(dir, 'bin');
    const run = path.join(dir, 'run');
    const features = path.join(dir, 'fe atures');
    [bin, run, features].forEach(d => fs.mkdirSync(d));
    fs.writeFileSync(path.join(bin, 'create_individual_features.py'), [
      '#!/bin/bash',
      // eslint-disable-next-line no-template-curly-in-string
      'for a in "$@"; do case "$a" in --seq_index=*) i="${a#--seq_index=}";; --output_dir=*) out="${a#--output_dir=}";; esac; done',
      'name=$(sed -n -e "$i p" msa_names.txt)',
      'echo "$@" > "args.$i.txt"',
      'sleep 1',
      'if [ "$name" = BAD ]; then echo boom >&2; exit 1; fi',
      'if [ "$name" = KILLED ]; then exit 137; fi',
      'touch "$out/${name}_af3_input.json.xz"',
      ''
    ].join('\n'), { mode: 0o755 });

    const proteins = ['AAA', 'BAD', 'CCC', 'KILLED', 'DDD', 'EEE'].map(name => ({ name, length: name === 'BAD' ? 50 : 100, sequence: 'M'.repeat(10) }));
    fs.writeFileSync(path.join(features, 'CCC_af3_input.json.xz'), '');
    const settings = { ...SETTINGS, msa_array_throttle: 3 };
    const resources = plan.msaResources(settings, proteins.length);
    const files = plan.buildRunFiles({ slug: 'x', settings, email: '', resources, proteins, featuresDir: features, redo: false });
    // the real submit.sh starts with an environment activation that does not exist here
    const loop = files['submit.sh'].split('\n').filter(l => l.startsWith('mkdir') || l.startsWith('seq ')).join('\n');
    Object.entries(files).forEach(([name, content]) => fs.writeFileSync(path.join(run, name), content));
    fs.chmodSync(path.join(run, 'run_one.sh'), 0o755);

    const started = Date.now();
    const result = spawnSync('bash', ['-c', loop], { cwd: run, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    const seconds = (Date.now() - started) / 1000;

    assert.notStrictEqual(result.status, 0, 'a failed protein must make the job fail');
    const timings = plan.parseTimings(fs.readFileSync(path.join(run, 'timings.tsv'), 'utf8'));
    assert.deepStrictEqual(timings.map(t => [t.index, t.status]), [[1, 'ok'], [2, 'failed'], [3, 'skipped'], [4, 'oom'], [5, 'ok'], [6, 'ok']]);
    assert.strictEqual(timings[3].exit, 137);
    assert.ok(timings[0].seconds >= 1 && timings[0].seconds <= 3);
    assert.strictEqual(timings[2].seconds, 0);
    assert.ok(fs.existsSync(path.join(features, 'AAA_af3_input.json.xz')) && fs.existsSync(path.join(features, 'EEE_af3_input.json.xz')));
    assert.ok(!fs.existsSync(path.join(run, 'args.3.txt')), 'the skipped protein must not be searched');
    assert.match(fs.readFileSync(path.join(run, 'logs', '2.log'), 'utf8'), /boom/);
    assert.match(fs.readFileSync(path.join(run, 'args.1.txt'), 'utf8'), /--data_dir=\/data\/db .*--seq_index=1/);
    assert.ok(seconds < 4.5, `five 1-second searches, three at a time, took ${seconds}s`);
    assert.ok(!fs.readFileSync(path.join(run, 'timings.tsv'), 'utf8').includes('AAA'), 'timings must hold no names');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The shared-library path: one protein is built into the shared folder and
// linked, one is already there and only linked, one is the user's own. A
// second run must not compute anything again, and "search again" must leave
// the shared file alone.
test('library proteins are built once into the shared folder and linked into the project', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msa-lib-'));
  try {
    const bin = path.join(dir, 'bin');
    const shared = path.join(dir, 'lib', 'features', 'S1');
    const features = path.join(dir, 'ws', 'features');
    const run = path.join(dir, 'run');
    [bin, shared, run].forEach(d => fs.mkdirSync(d, { recursive: true }));
    fs.writeFileSync(path.join(bin, 'create_individual_features.py'), [
      '#!/bin/bash',
      // eslint-disable-next-line no-template-curly-in-string
      'for a in "$@"; do case "$a" in --seq_index=*) i="${a#--seq_index=}";; --output_dir=*) out="${a#--output_dir=}";; esac; done',
      'name=$(sed -n -e "$i p" msa_names.txt)',
      'echo "$name" >> "$CALLS"',
      'echo features > "$out/${name}_af3_input.json.xz"',
      ''
    ].join('\n'), { mode: 0o755 });
    fs.writeFileSync(path.join(shared, 'LIB2_af3_input.json.xz'), 'already there');

    const proteins = [
      { name: 'LIB1', length: 10, sequence: 'M'.repeat(10), outDir: shared },
      { name: 'LIB2', length: 10, sequence: 'M'.repeat(10), outDir: shared },
      { name: 'OWN', length: 10, sequence: 'M'.repeat(10) }
    ];
    fs.mkdirSync(path.join(shared, 'index'));
    const resources = plan.msaResources(SETTINGS, 3);
    const execute = redo => {
      const files = plan.buildRunFiles({ slug: 'x', settings: SETTINGS, email: '', resources, proteins, featuresDir: features, redo });
      fs.mkdirSync(path.join(run, 'index'), { recursive: true });
      Object.entries(files).forEach(([name, content]) => fs.writeFileSync(path.join(run, name), content));
      fs.rmSync(path.join(run, 'timings.tsv'), { force: true });
      fs.mkdirSync(path.join(run, 'logs'), { recursive: true });
      const loop = files['submit.sh'].split('\n').filter(l => l.startsWith('seq ')).join('\n');
      return spawnSync('bash', ['-c', loop], { cwd: run, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: path.join(dir, 'calls.txt') } });
    };
    const calls = () => (fs.existsSync(path.join(dir, 'calls.txt')) ? fs.readFileSync(path.join(dir, 'calls.txt'), 'utf8').split('\n').filter(Boolean).sort() : []);

    assert.strictEqual(execute(false).status, 0);
    assert.deepStrictEqual(calls(), ['LIB1', 'OWN'], 'the protein already in the library is not searched');
    assert.ok(fs.existsSync(path.join(shared, 'LIB1_af3_input.json.xz')));
    ['LIB1', 'LIB2'].forEach(name => {
      const link = path.join(features, `${name}_af3_input.json.xz`);
      assert.ok(fs.lstatSync(link).isSymbolicLink(), `${name} is linked, not copied`);
      assert.strictEqual(fs.readlinkSync(link), path.join(shared, `${name}_af3_input.json.xz`));
    });
    assert.ok(!fs.lstatSync(path.join(features, 'OWN_af3_input.json.xz')).isSymbolicLink(), 'own features stay in the project');
    assert.ok(fs.existsSync(path.join(shared, '.locks', 'LIB1.lock')));
    const made = path.join(shared, 'LIB1_af3_input.json.xz');
    assert.strictEqual(fs.statSync(made).mode & 0o777, 0o644, 'nobody else can change a published file');
    assert.strictEqual(fs.statSync(made).nlink, 1);
    const { sha256 } = plan.indexRecord('M'.repeat(10));
    const index = JSON.parse(fs.readFileSync(path.join(shared, 'index', `${sha256}.json`), 'utf8'));
    assert.deepStrictEqual(index, { sha256, length: 10, sequence: 'M'.repeat(10), file: 'LIB1_af3_input.json.xz', templates: true, search: 'database' });
    const hidden = [shared, path.join(shared, 'index')].flatMap(d => fs.readdirSync(d)).filter(n => n.startsWith('.new.'));
    assert.deepStrictEqual(hidden, []);

    fs.rmSync(path.join(dir, 'calls.txt'));
    assert.strictEqual(execute(false).status, 0);
    assert.deepStrictEqual(calls(), [], 'a second run computes nothing');

    assert.strictEqual(execute(true).status, 0);
    assert.deepStrictEqual(calls(), ['OWN'], 'search again redoes the own protein and never a shared one');
    assert.strictEqual(fs.readFileSync(path.join(shared, 'LIB2_af3_input.json.xz'), 'utf8'), 'already there');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Other work takes the job's place: Slurm stops everything with TERM and later
// starts the same script again, in the same folder.
test('a precompute job that is stopped and started again leaves nothing half made', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msa-again-'));
  try {
    const bin = path.join(dir, 'bin');
    const shared = path.join(dir, 'lib', 'features', 'S1');
    const run = path.join(dir, 'run');
    [bin, path.join(shared, 'index'), path.join(run, 'index'), path.join(run, 'logs')].forEach(d => fs.mkdirSync(d, { recursive: true }));
    // the second protein writes part of its file and then hangs, the first time
    fs.writeFileSync(path.join(bin, 'create_individual_features.py'), [
      '#!/bin/bash',
      // eslint-disable-next-line no-template-curly-in-string
      'for a in "$@"; do case "$a" in --seq_index=*) i="${a#--seq_index=}";; --output_dir=*) out="${a#--output_dir=}";; esac; done',
      'name=$(sed -n -e "$i p" msa_names.txt)',
      'echo "$name" >> calls.txt',
      'echo part > "$out/${name}_af3_input.json.xz"',
      'if [ "$name" = TWO ] && [ ! -e again ]; then touch hanging; exec sleep 30; fi',
      'echo whole > "$out/${name}_af3_input.json.xz"',
      ''
    ].join('\n'), { mode: 0o755 });
    const proteins = ['ONE', 'TWO'].map((name, i) => ({ name, length: 10, sequence: 'M'.repeat(10 + i), outDir: shared }));
    const resources = { ...plan.msaResources(SETTINGS, 2), parallel: 1 };
    const files = plan.buildRunFiles({ slug: 'x', settings: { ...SETTINGS, msa_partition: 'bulk' }, email: '', resources, proteins, featuresDir: '', redo: false, service: true });
    assert.match(files['submit.sh'], /#SBATCH --partition=bulk\n#SBATCH --no-requeue\n/);
    Object.entries(files).forEach(([name, content]) => fs.writeFileSync(path.join(run, name), content));
    // the real submit.sh without the activation and the environment check
    const lines = files['submit.sh'].split('\n');
    const cleanup = lines.slice(lines.findIndex(l => l.startsWith('# This job may be a second start')), lines.findIndex(l => l.startsWith("printf '%s\\n'")) + 1);
    const script = ['mkdir -p logs', ...cleanup, ...lines.filter(l => l.startsWith('seq '))].join('\n');
    const env = restarts => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, SLURM_JOB_ID: '4242', SLURM_RESTART_COUNT: restarts });

    const child = spawn('bash', ['-c', script], { cwd: run, env: env('0'), detached: true, stdio: 'ignore' });
    const ended = new Promise(resolve => child.on('exit', resolve));
    for (let i = 0; i < 200 && !fs.existsSync(path.join(run, 'hanging')); i += 1) await new Promise(r => setTimeout(r, 50));
    // as Slurm does: every process of the job, the search's own group included
    const tree = pid => [pid, ...spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number).flatMap(tree)];
    tree(child.pid).forEach(pid => { try { process.kill(pid, 'SIGTERM'); } catch (err) { /* gone already */ } });
    await ended;
    await new Promise(r => setTimeout(r, 300));
    const timings = () => plan.parseTimings(fs.readFileSync(path.join(run, 'timings.tsv'), 'utf8'), { keepRunning: true }).map(t => [t.index, t.status]);
    assert.deepStrictEqual(timings(), [[1, 'ok'], [2, 'running']], 'stopped is not failed');
    assert.deepStrictEqual(fs.readdirSync(shared).filter(n => n.includes('TWO') || n.startsWith('.new.')), []);

    // what a kill in the middle of putting a file in place would leave, and
    // the first protein stopped before its index record
    fs.writeFileSync(path.join(shared, '.new.4242.abc'), 'half');
    fs.writeFileSync(path.join(shared, '.new.other-job'), 'in the making');
    const first = path.join(shared, 'index', `${plan.indexRecord('M'.repeat(10)).sha256}.json`);
    fs.rmSync(first);
    fs.writeFileSync(path.join(run, 'again'), '');
    assert.strictEqual(spawnSync('bash', ['-c', script], { cwd: run, env: env('1') }).status, 0);
    assert.deepStrictEqual(timings(), [[1, 'ok'], [2, 'ok']], 'the finished search keeps its own line');
    assert.deepStrictEqual(fs.readFileSync(path.join(run, 'calls.txt'), 'utf8').split('\n').filter(Boolean), ['ONE', 'TWO', 'TWO']);
    assert.strictEqual(fs.readFileSync(path.join(shared, 'TWO_af3_input.json.xz'), 'utf8'), 'whole\n');
    assert.ok(fs.existsSync(first), 'the missing index record is made');
    assert.deepStrictEqual(fs.readdirSync(shared).filter(n => n.startsWith('.new.')), ['.new.other-job']);
    assert.strictEqual(fs.readFileSync(path.join(run, 'restarts'), 'utf8'), '1\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
