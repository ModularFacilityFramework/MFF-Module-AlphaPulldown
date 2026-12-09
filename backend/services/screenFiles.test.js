const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const screenPlan = require('./screenPlan');
const { writeProvenance, writeBatchFiles } = require('./screenFiles');

// Real files in a real, empty workspace: no fake file system. The start of a
// screen in production failed (0.1.96 to 0.1.100) because the screen's folder
// was never made before provenance.json was written.
test('a screen starts on an empty workspace: its folder, provenance and a batch are written', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screenstart-'));
  try {
    const screenDir = path.join(root, 'module-AlphaPulldown', 'P2', 'screen', 'screen-6');
    assert.ok(!fs.existsSync(path.join(root, 'module-AlphaPulldown')));
    await writeProvenance(root, screenDir, { module: { id: 'alphapulldown' }, predictor: 'alphafold3' });
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(screenDir, 'provenance.json'), 'utf8')).predictor, 'alphafold3');

    const settings = { env_name: 'e', env_manager: 'micromamba', mamba_exe: '/m/micromamba', mamba_root: '/m' };
    const site = { weightsDir: '/w', partition: 'gpu', gres: 'gpu:1', judgeEnv: 'alphajudge' };
    const files = screenPlan.buildBatchFiles({ slug: 'ap-scr-6-1', settings, site, email: '', options: {}, featureDirs: ['/f'], folds: [{ ord: 1, spec: 'A,1;B,1', residues: 10 }] });
    const batchDir = path.join(screenDir, 'batch-1');
    await writeBatchFiles(root, batchDir, files);
    for (const sub of ['logs', 'folds', 'work']) assert.ok(fs.statSync(path.join(batchDir, sub)).isDirectory());
    assert.ok(fs.statSync(path.join(batchDir, 'run_fold.sh')).mode & 0o100);
    assert.ok(fs.existsSync(path.join(batchDir, 'folds.txt')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a second start into the same folder works too', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screenstart-'));
  try {
    const screenDir = path.join(root, 'screen-1');
    await writeProvenance(root, screenDir, { a: 1 });
    await writeProvenance(root, screenDir, { a: 2 });
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(screenDir, 'provenance.json'), 'utf8')).a, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
