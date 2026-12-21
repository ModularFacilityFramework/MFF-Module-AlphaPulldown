const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const plan = require('./msaPlan');

const files = plan.buildRunFiles({
  slug: 'x',
  settings: { data_dir: '/d', msa_time: '1:00:00', max_template_date: '', pdb_seqres_path: '', msa_cpus_per_task: 4, msa_mem: '8G', env_manager: 'micromamba', env_name: 'a' },
  email: '',
  resources: plan.msaResources({ msa_array_throttle: 1, msa_cpus_per_task: 4, msa_mem: '8G', msa_time: '1:00:00' }, 1),
  proteins: [{ name: 'P1', length: 3, sequence: 'MKT' }],
  featuresDir: '/f',
  redo: false
});

test('the feature search is started through run_features.py, with the job\'s CPUs', () => {
  assert.match(files['run_one.sh'], /run_features\.py create_individual_features\.py/);
  assert.ok(files['run_features.py']);
});

test('run_features.py holds every --cpu 8 of the programs it starts to a quarter of the job\'s CPUs and runs the script', t => {
  const python = ['python3', 'python'].find(name => spawnSync(name, ['-V']).status === 0);
  if (!python) return t.skip('no python here');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-cpu-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'run_features.py'), files['run_features.py']);
  fs.writeFileSync(path.join(dir, 'fake.py'), 'import subprocess, sys\nprint(subprocess.run(["echo", "hmmsearch", "--cpu", "8", "-cpu", "8", "--cpu=8"], capture_output=True, text=True).stdout.strip(), sys.argv[1:])\n');
  const result = spawnSync(python, ['run_features.py', path.join(dir, 'fake.py'), 'a'], { cwd: dir, env: { ...process.env, SLURM_CPUS_PER_TASK: '4' }, encoding: 'utf8' });
  assert.equal(result.status, 0);
  // four searches run at once, so each gets a quarter of the job's 4 CPUs
  assert.match(result.stdout, /hmmsearch --cpu 1 -cpu 1 --cpu=1 \['a'\]/);
  const more = spawnSync(python, ['run_features.py', path.join(dir, 'fake.py'), 'a'], { cwd: dir, env: { ...process.env, SLURM_CPUS_PER_TASK: '8' }, encoding: 'utf8' });
  assert.match(more.stdout, /hmmsearch --cpu 2 -cpu 2 --cpu=2 \['a'\]/);
  const fewer = spawnSync(python, ['run_features.py', path.join(dir, 'fake.py'), 'a'], { cwd: dir, env: { ...process.env, SLURM_CPUS_PER_TASK: '2' }, encoding: 'utf8' });
  assert.match(fewer.stdout, /hmmsearch --cpu 1 -cpu 1 --cpu=1 \['a'\]/);
});
