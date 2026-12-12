// A job asks Slurm for the memory its longest protein needs, a job never mixes
// memory steps, and a search Slurm's memory limit killed is reported as out of
// memory with the figures.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const plan = require('./msaPlan');
const runPlan = require('./featureRunPlan');

const SETTINGS = { env_manager: 'micromamba', env_name: 'e', data_dir: '/data/db', max_template_date: '2050-01-01', msa_cpus_per_task: 1, msa_mem: '64G', msa_time: '1:00:00', msa_array_throttle: 1 };
const GB = 1024;

test('memory grows with the longest protein of the job and never falls below the Setup value', () => {
  const mem = longest => plan.memoryMBFor('64G', longest);
  assert.strictEqual(mem(0), 64 * GB);
  assert.strictEqual(mem(999), 64 * GB);
  assert.strictEqual(mem(1000), 160 * GB);
  assert.strictEqual(mem(1353), 160 * GB);
  assert.strictEqual(mem(2000), 256 * GB);
  assert.strictEqual(mem(3500), 384 * GB);
  // a Setup value above the step is kept
  assert.strictEqual(plan.memoryMBFor('300G', 1200), 300 * GB);
  assert.strictEqual(runPlan.batchResources(SETTINGS, 1, 1337).mem, `${160 * GB}M`);
  assert.strictEqual(runPlan.batchResources(SETTINGS, 1, 400).mem, `${64 * GB}M`);
  // templates only: no search, so the caller's own value
  assert.strictEqual(runPlan.batchResources({ ...SETTINGS, msa_mem: '16G' }, 1, 0).mem, `${16 * GB}M`);
});

test('a job never holds proteins of two memory steps', () => {
  const proteins = Array.from({ length: 500 }, (_, i) => ({ name: `P${i}`, length: 100 + i * 4 }));
  const made = runPlan.batches(proteins);
  assert.strictEqual(made.flat().length, 500);
  for (const batch of made) assert.strictEqual(new Set(batch.map(p => plan.memoryStep(p.length))).size, 1);
  assert.deepStrictEqual(made.flat().map(p => p.length), proteins.map(p => p.length));
  // the batches that hold 1000 residues and more ask for the big memory
  const asks = made.map(b => runPlan.batchResources(SETTINGS, b.length, Math.max(...b.map(p => p.length))).memMB);
  assert.ok(made.every((b, i) => (Math.max(...b.map(p => p.length)) >= 1000) === (asks[i] >= 160 * GB)));
});

test('both scripts are valid shell and look for a memory kill', () => {
  const one = plan.buildRunOneScript(SETTINGS, { featuresDir: '', redo: false, service: true });
  const templates = plan.buildRunFiles({ slug: 'x', settings: SETTINGS, email: '', resources: plan.msaResources(SETTINGS, 1), proteins: [{ name: 'P1', length: 3, sequence: 'MKT', outDir: '/x' }], featuresDir: '', redo: false, service: true, templatesSince: 1 })['run_one.sh'];
  for (const script of [one, templates]) {
    assert.match(script, /oom_kills/);
    assert.strictEqual(spawnSync('bash', ['-n'], { input: script }).status, 0);
  }
});

test('a search that was killed is recorded as out of memory with what it asked for', { skip: process.platform === 'win32' }, t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-mem-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const [bin, set, run] = ['bin', 'set', 'run'].map(n => path.join(base, n));
  [bin, run, path.join(run, 'logs'), path.join(run, 'index'), path.join(set, 'index'), path.join(set, '.locks')].forEach(d => fs.mkdirSync(d, { recursive: true }));
  fs.writeFileSync(path.join(bin, 'create_individual_features.py'), '#!/bin/bash\nkill -9 $$\n', { mode: 0o755 });
  const written = plan.buildRunFiles({ slug: 'x', settings: SETTINGS, email: '', resources: plan.msaResources(SETTINGS, 1), proteins: [{ name: 'P1', length: 1337, sequence: 'M'.repeat(1337), outDir: set }], featuresDir: '', redo: false, service: true });
  Object.entries(written).forEach(([name, content]) => fs.writeFileSync(path.join(run, name), content));
  const result = spawnSync('bash', ['run_one.sh', '1'], { cwd: run, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SLURM_MEM_PER_NODE: '65536' } });
  assert.notStrictEqual(result.status, 0);
  assert.deepStrictEqual(plan.parseTimings(fs.readFileSync(path.join(run, 'timings.tsv'), 'utf8')).map(r => r.status), ['oom']);
  assert.match(fs.readFileSync(path.join(run, 'logs', '1.log'), 'utf8'), /^Out of memory: .*more than the 65536 MB this job asked for/m);
});
