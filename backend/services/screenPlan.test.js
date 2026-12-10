/* eslint-disable no-template-curly-in-string -- shell snippets are written as plain strings */
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const plan = require('./screenPlan');

const site = { weightsDir: '/w/af3', partition: 'gpu', gres: 'gpu:1', judgeEnv: 'alphajudge', weightsProblem: '' };
const settings = { env_name: 'alphafold3_alphapulldown', env_manager: 'micromamba', mamba_exe: '/m/micromamba', mamba_root: '/m' };
const folds = n => Array.from({ length: n }, (_, k) => ({ ord: k + 1, spec: `A,1;B${k},1`, residues: 500 + k }));

test('options are held to a sane range', () => {
  assert.deepStrictEqual(plan.cleanOptions({}), { seeds: 1, diffusionSamples: 5, recycles: 10 });
  assert.deepStrictEqual(plan.cleanOptions({ seeds: 0, diffusionSamples: 99, recycles: 3.5 }), { seeds: 1, diffusionSamples: 5, recycles: 10 });
  assert.deepStrictEqual(plan.cleanOptions({ seeds: 3, diffusionSamples: 2, recycles: 4 }), { seeds: 3, diffusionSamples: 2, recycles: 4 });
});

test('folds are shared out in at most 40 batches of at least 20', () => {
  assert.strictEqual(plan.splitBatches(folds(5)).length, 1);
  assert.strictEqual(plan.splitBatches(folds(45)).map(b => b.folds.length).join(), '20,20,5');
  const big = plan.splitBatches(folds(2000));
  assert.ok(big.length <= 40);
  assert.strictEqual(big.reduce((s, b) => s + b.folds.length, 0), 2000);
  assert.strictEqual(big[0].klass, 'all');
});

test('the time limit of a batch is the per-fold limit times its folds, capped at a week', () => {
  assert.strictEqual(plan.batchResources(2).timeSeconds, 8 * 3600);
  assert.strictEqual(plan.batchResources(100).timeSeconds, 7 * 86400);
});

test('the problems name the missing weights folder', () => {
  assert.match(plan.screenProblems({ site: { ...site, weightsProblem: 'The weights folder is not set' }, settings }).join(' '), /weights folder/);
  assert.deepStrictEqual(plan.screenProblems({ site, settings }), []);
});

test('the batch asks for a GPU, is never requeued and folds one at a time', () => {
  const files = plan.buildBatchFiles({ slug: 'ap-scr-1-1', settings, site, email: 'a@b.c', options: {}, featureDirs: ['/lib/set'], folds: folds(3) });
  assert.match(files['submit.sh'], /#SBATCH --gres=gpu:1/);
  assert.match(files['submit.sh'], /#SBATCH --partition=gpu/);
  assert.match(files['submit.sh'], /#SBATCH --no-requeue/);
  assert.doesNotMatch(files['submit.sh'], /#SBATCH --requeue/);
  assert.match(files['submit.sh'], /xargs -P 1 -n 1 bash \.\/run_fold\.sh/);
  assert.match(files['submit.sh'], /--mail-user=a@b\.c/);
  assert.strictEqual(files['folds.txt'], 'A,1;B0,1\nA,1;B1,1\nA,1;B2,1\n');
  assert.strictEqual(files['fold_ords.txt'], '1\n2\n3\n');
  assert.strictEqual(files['feature_dirs.txt'], '/lib/set\n');
});

test('a fold is made under a temporary name and renamed whole; a whole fold is skipped', () => {
  const script = plan.buildRunFoldScript({ settings, site, options: { seeds: 2 }, featureDirs: ['/x'] });
  assert.match(script, /--fold_backend=alphafold3/);
  assert.match(script, /--data_dir='\/w\/af3'/);
  assert.match(script, /--num_seeds=2/);
  assert.match(script, /mv -T -- "\$dest" "\$final"/);
  assert.match(script, /\[ -f "\$final\/\.done" \]/);
  assert.match(script, /\[ "\$code" -ne 143 \] \|\| exit 143/);
  assert.match(script, /"\$MAMBA_EXE" run -n 'alphajudge' alphajudge/);
});

test('the scripts are valid shell', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenplan-'));
  try {
    const files = plan.buildBatchFiles({ slug: 'ap-scr-1-1', settings, site, email: '', options: {}, featureDirs: ['/lib/set'], folds: folds(2) });
    for (const name of ['submit.sh', 'run_fold.sh']) {
      fs.writeFileSync(path.join(dir, name), files[name]);
      execFileSync('bash', ['-n', path.join(dir, name)]);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a fold is skipped when it is already whole (run for real with a fake predictor)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenrun-'));
  try {
    const batch = path.join(dir, 'batch-1');
    fs.mkdirSync(path.join(batch, 'logs'), { recursive: true });
    fs.mkdirSync(path.join(batch, 'folds', '7'), { recursive: true });
    fs.writeFileSync(path.join(batch, 'folds', '7', '.done'), '');
    const files = plan.buildBatchFiles({ slug: 's', settings, site, email: '', options: {}, featureDirs: ['/lib/set'], folds: [{ ord: 7, spec: 'A,1;B,1', residues: 10 }] });
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(batch, name), content);
    execFileSync('bash', ['./run_fold.sh', '1'], { cwd: batch });
    const lines = fs.readFileSync(path.join(batch, 'timings.tsv'), 'utf8').trim().split('\n');
    assert.strictEqual(lines.length, 1);
    assert.strictEqual(lines[0].split('\t')[4], 'skipped');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A fold run for real with stand-ins for the predictor and for AlphaJudge.
function standIns(dir, { fail = false } = {}) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const predictor = [
    '#!/bin/bash',
    'for a in "$@"; do case "$a" in --output_path=*) out="${a#--output_path=}";; esac; done',
    fail ? 'echo "boom" >&2; exit 1' : 'mkdir -p "$out/job" && echo \'{"iptm": 0.5}\' > "$out/job/job_summary_confidences.json"; exit 0'
  ].join('\n');
  fs.writeFileSync(path.join(bin, 'run_multimer_jobs.py'), predictor, { mode: 0o755 });
  const judge = ['#!/bin/bash', 'while [ $# -gt 0 ]; do [ "$1" = "-o" ] && echo "jobs,ipsae" > "$2" && echo "job,0.7" >> "$2"; shift; done', 'exit 0'].join('\n');
  fs.writeFileSync(path.join(bin, 'micromamba'), judge, { mode: 0o755 });
  return bin;
}

function runOne(dir, bin, foldRows) {
  const batch = path.join(dir, 'batch-1');
  fs.mkdirSync(path.join(batch, 'logs'), { recursive: true });
  const files = plan.buildBatchFiles({ slug: 's', settings, site, email: '', options: {}, featureDirs: ['/lib/set'], folds: foldRows });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(batch, name), content);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, MAMBA_EXE: path.join(bin, 'micromamba') };
  let code = 0;
  try {
    execFileSync('bash', ['./run_fold.sh', '1'], { cwd: batch, env, stdio: 'ignore' });
  } catch (err) {
    code = err.status;
  }
  const timings = fs.readFileSync(path.join(batch, 'timings.tsv'), 'utf8').trim().split('\n').map(l => l.split('\t'));
  return { batch, code, timings };
}

test('a finished fold is renamed into place with its score file, and a second start skips it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenrun-'));
  try {
    const bin = standIns(dir);
    const first = runOne(dir, bin, [{ ord: 3, spec: 'A,1;B,1', residues: 10 }]);
    assert.strictEqual(first.code, 0);
    assert.ok(fs.existsSync(path.join(first.batch, 'folds', '3', '.done')));
    assert.ok(fs.existsSync(path.join(first.batch, 'folds', '3', 'scores_summary.csv')));
    assert.strictEqual(fs.readdirSync(path.join(first.batch, 'work')).length, 0);
    assert.strictEqual(first.timings[first.timings.length - 1][4], 'ok');
    const second = runOne(dir, bin, [{ ord: 3, spec: 'A,1;B,1', residues: 10 }]);
    assert.strictEqual(second.timings[second.timings.length - 1][4], 'skipped');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed fold leaves nothing that looks whole and is recorded as failed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenrun-'));
  try {
    const bin = standIns(dir, { fail: true });
    const result = runOne(dir, bin, [{ ord: 4, spec: 'A,1;B,1', residues: 10 }]);
    assert.notStrictEqual(result.code, 0);
    assert.ok(!fs.existsSync(path.join(result.batch, 'folds', '4')));
    assert.strictEqual(fs.readdirSync(path.join(result.batch, 'work')).length, 0);
    assert.strictEqual(result.timings[result.timings.length - 1][4], 'failed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a fold that cannot make its folders says so in its log and is recorded as failed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenrun-'));
  try {
    const bin = standIns(dir);
    const batch = path.join(dir, 'batch-1');
    fs.mkdirSync(path.join(batch, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(batch, 'work'), 'in the way');
    const files = plan.buildBatchFiles({ slug: 's', settings, site, email: '', options: {}, featureDirs: ['/lib/set'], folds: [{ ord: 5, spec: 'A,1;B,1', residues: 10 }] });
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(batch, name), content);
    let code = 0;
    try {
      execFileSync('bash', ['./run_fold.sh', '1'], { cwd: batch, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' });
    } catch (err) {
      code = err.status;
    }
    assert.strictEqual(code, 1);
    assert.match(fs.readFileSync(path.join(batch, 'logs', '1.log'), 'utf8'), /Could not make the folder of this fold/);
    const last = fs.readFileSync(path.join(batch, 'timings.tsv'), 'utf8').trim().split('\n').pop().split('\t');
    assert.strictEqual(last[4], 'failed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the batch keeps everything inside its own folder', () => {
  const files = plan.buildBatchFiles({ slug: 's', settings, site, email: '', options: {}, featureDirs: ['/x'], folds: folds(1) });
  assert.doesNotMatch(`${files['run_fold.sh']}${files['submit.sh']}`, /\.\.\//);
});

test('large folds go to batches of their own that ask for the big cards', () => {
  const mixed = [{ ord: 1, spec: 'a', residues: 900 }, { ord: 2, spec: 'b', residues: 3000 }, { ord: 3, spec: 'c', residues: 1000 }];
  const batches = plan.splitBatches(mixed, 1500);
  assert.deepStrictEqual(batches.map(b => [b.klass, b.folds.map(f => f.ord)]), [['small', [1, 3]], ['large', [2]]]);
  const bigSite = { ...site, gresLarge: 'gpu:rtxpro6000_0:1' };
  const large = plan.buildBatchFiles({ slug: 's', settings, site: bigSite, email: '', options: {}, featureDirs: ['/x'], folds: [mixed[1]], klass: 'large' });
  const small = plan.buildBatchFiles({ slug: 's', settings, site: bigSite, email: '', options: {}, featureDirs: ['/x'], folds: [mixed[0]], klass: 'small' });
  assert.match(large['submit.sh'], /#SBATCH --gres=gpu:rtxpro6000_0:1/);
  assert.match(small['submit.sh'], /#SBATCH --gres=gpu:1/);
  // without a big-card request the large folds use the ordinary one
  const none = plan.buildBatchFiles({ slug: 's', settings, site, email: '', options: {}, featureDirs: ['/x'], folds: [mixed[1]], klass: 'large' });
  assert.match(none['submit.sh'], /#SBATCH --gres=gpu:1/);
});

test('a multimer batch converts the features inside its own folder and never reads a pickle from a shared one', () => {
  const settings = { env_manager: 'micromamba', env_name: 'e' };
  const site = { partition: 'gpu', gres: 'gpu:1', gresLarge: '', weightsDir: '/w', af2WeightsDir: '/af2', judgeEnv: 'alphajudge' };
  const files = plan.buildBatchFiles({ slug: 's', settings, site, email: '', options: { seeds: 2, recycles: 3 }, featureDirs: ['/lib/set', '/own/features'], folds: [{ ord: 1, spec: 'A,1;B,2', residues: 10 }], predictor: 'multimer' });
  assert.match(files['af3_to_af2_features.py'], /def feature_dict_for/);
  const script = files['run_fold.sh'];
  assert.match(script, /af3_to_af2_features\.py --out af2feat/);
  assert.match(script, /--monomer_objects_dir="\$PWD\/af2feat"/);
  assert.doesNotMatch(script, /--monomer_objects_dir="\$dirs"/);
  assert.match(script, /--fold_backend=alphafold2/);
  assert.match(script, /--data_dir='?\/af2'?/);
  assert.match(script, /--num_predictions_per_model=2 /);
  assert.match(script, /ranking_debug\.json/);
  const af3 = plan.buildBatchFiles({ slug: 's', settings, site, email: '', options: {}, featureDirs: ['/x'], folds: [{ ord: 1, spec: 'A,1;B,1', residues: 10 }] });
  assert.strictEqual(af3['af3_to_af2_features.py'], undefined);
  assert.match(af3['run_fold.sh'], /--fold_backend=alphafold3/);
});

test('a multimer screen needs the AlphaFold 2 weights, an AlphaFold 3 one does not', () => {
  const settings = { env_name: 'e' };
  const site = { weightsProblem: '', af2WeightsProblem: 'The AlphaFold 2 model parameters folder is not set' };
  assert.match(plan.screenProblems({ site, settings, predictor: 'multimer' }).join(' '), /AlphaFold 2 model parameters/);
  assert.deepStrictEqual(plan.screenProblems({ site, settings }), []);
  assert.strictEqual(plan.cleanPredictor('multimer'), 'multimer');
  assert.strictEqual(plan.cleanPredictor('x'), 'alphafold3');
});

test('an AlphaFold 3 fold is written with the feature file names, which is what the parser resolves', () => {
  assert.strictEqual(plan.inputSpecOf('A,1;B,2'), 'A_af3_input.json,1;B_af3_input.json,2');
  assert.strictEqual(plan.inputSpecOf('YP_01.1,3'), 'YP_01.1_af3_input.json,3');
  const files = plan.buildBatchFiles({ slug: 's', settings, site, email: '', options: {}, featureDirs: ['/x'], folds: [{ ord: 4, spec: 'A,1;B,2', residues: 10 }] });
  assert.strictEqual(files['fold_inputs.txt'], 'A_af3_input.json,1;B_af3_input.json,2\n');
  assert.strictEqual(files['folds.txt'], 'A,1;B,2\n');
  assert.match(files['run_fold.sh'], /input=\$\(sed -n -e "\$i p" fold_inputs\.txt\)/);
  assert.match(files['run_fold.sh'], /printf '%s\\n' "\$input" > "\$dest\/fold\.txt"/);
  const multimer = plan.buildBatchFiles({ slug: 's', settings, site: { ...site, af2WeightsDir: '/af2' }, email: '', options: {}, featureDirs: ['/x'], folds: [{ ord: 4, spec: 'A,1;B,2', residues: 10 }], predictor: 'multimer' });
  assert.match(multimer['run_fold.sh'], /printf '%s\\n' "\$spec" > "\$dest\/fold\.txt"/);
});

// With the real AlphaPulldown parser (skipped where its environment is not installed):
// 0.1.96 to 0.1.105 wrote plain names, which it looks up only as pickles, so every fold failed.
const PYTHON = '/home/linuxhomes/software/micromamba/envs/alphafold3_alphapulldown/bin/python';
test('the real parser finds the folds as written', { skip: !fs.existsSync(PYTHON) }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-'));
  try {
    for (const name of ['P1', 'P2.1']) fs.writeFileSync(path.join(dir, `${name}_af3_input.json.xz`), 'x');
    const files = plan.buildBatchFiles({ slug: 's', settings, site, email: '', options: {}, featureDirs: [dir], folds: [{ ord: 1, spec: 'P1,1;P2.1,2', residues: 10 }] });
    const code = 'import sys\nfrom alphapulldown_input_parser import parse_fold\nspec = open(sys.argv[2]).read().strip().replace(",", ":").replace(";", "+")\nprint(len(parse_fold([spec], [sys.argv[1]], "+")[0]))\n';
    const run = file => execFileSync(PYTHON, ['-I', '-c', code, dir, file]).toString().trim();
    const written = path.join(dir, 'fold_inputs.txt');
    fs.writeFileSync(written, files['fold_inputs.txt']);
    assert.strictEqual(run(written), '3');
    const plain = path.join(dir, 'folds.txt');
    fs.writeFileSync(plain, files['folds.txt']);
    assert.throws(() => run(plain), /./);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one seed leaves --num_seeds out, because AlphaFold 3 refuses a value of 1', () => {
  const one = plan.buildRunFoldScript({ settings, site, options: { seeds: 1 }, featureDirs: ['/x'] });
  assert.doesNotMatch(one, /--num_seeds/);
  assert.match(plan.buildRunFoldScript({ settings, site, options: { seeds: 3 }, featureDirs: ['/x'] }), /--num_seeds=3 /);
});
