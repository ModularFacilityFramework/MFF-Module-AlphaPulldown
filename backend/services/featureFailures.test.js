// A precompute batch whose protein fails keeps its others and ends well. A
// failed, cancelled or killed job is never sent again by the module: the user
// presses Resume (order of 10/12/2026).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const plan = require('./msaPlan');
const runPlan = require('./featureRunPlan');

const SETTINGS = { env_manager: 'micromamba', env_name: 'e', msa_partition: '', data_dir: '/d', pdb_seqres_path: '', slurm_mail_type: '' };
const resources = { parallel: 1, cpus: 1, mem: '1G', time: '01:00:00', rounds: 5 };

test('in a service batch one failing protein does not fail the batch or stop the others', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-'));
  try {
    const script = plan.buildSubmitScript({ slug: 's', settings: SETTINGS, email: '', resources, count: 5, service: true });
    const at = script.split('\n').findIndex(l => l.startsWith('seq 1 5 | xargs'));
    assert.ok(at > 0);
    // a stand-in for run_one.sh: protein 2 fails (exit 1), the others succeed
    fs.writeFileSync(path.join(dir, 'run_one.sh'), '#!/bin/bash\necho "$1" >> ran.txt\n[ "$1" != 2 ]\n');
    fs.writeFileSync(path.join(dir, 'tail.sh'), ['set -uo pipefail', ...script.split('\n').slice(at)].join('\n'));
    const done = spawnSync('bash', ['tail.sh'], { cwd: dir });
    assert.strictEqual(done.status, 0, 'the batch ends well');
    assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').trim().split('\n'), ['1', '2', '3', '4', '5']);
    // a user's own search keeps the plain exit code
    const own = plan.buildSubmitScript({ slug: 's', settings: SETTINGS, email: '', resources, count: 5 });
    fs.writeFileSync(path.join(dir, 'tail.sh'), ['set -uo pipefail', ...own.split('\n').slice(own.split('\n').findIndex(l => l.startsWith('seq 1 5 | xargs')))].join('\n'));
    assert.strictEqual(spawnSync('bash', ['tail.sh'], { cwd: dir }).status, 123);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const names = n => Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, length: 100 }));
const result = (name, status, job = 1) => ({ name, status, job_id: job, length: 100, exit_code: status === 'failed' ? 1 : 0, error: status === 'failed' ? 'Jackhmmer failed' : '' });

test('failed proteins are listed with their reason and left for the user to resume', () => {
  const results = [result('P2', 'failed', 1), result('P2', 'failed', 2), result('P3', 'oom', 1)];
  const { counts, failed } = runPlan.counts(names(5).map(p => p.name), new Set(['P1']), results, new Set());
  assert.strictEqual(counts.failed, 2);
  assert.deepStrictEqual(failed.map(f => [f.name, f.status]), [['P2', 'failed'], ['P3', 'oom']]);
  assert.strictEqual(failed[0].error, 'Jackhmmer failed');
  // nothing is sent but by the user: the run is 'interrupted' once its jobs have ended, and Resume is the way on
  assert.strictEqual(runPlan.runState({ status: 'running' }, [{ id: 1, state: 'FAILED', slurm_job_id: 5 }], counts, false), 'interrupted');
});

test('the module has no way to send a failed, cancelled or killed job again by itself', () => {
  for (const gone of ['autoResume', 'retryNow', 'memoryFor', 'memoryGroups', 'failedAttempts', 'MAX_PROTEIN_ATTEMPTS', 'MAX_IDLE_RESTARTS', 'MAX_MEMORY_FACTOR']) {
    assert.strictEqual(runPlan[gone], undefined, gone);
  }
  const root = path.join(__dirname, '..');
  const hits = [];
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
    const file = path.join(d, e.name);
    if (e.isDirectory()) walk(file);
    else if (/\.js$/.test(e.name) && !/\.test\.js$/.test(e.name) && /scontrol requeue|#SBATCH --requeue|ByItself|featureAutoResumeMs|'auto-resumed'|'retried'/.test(fs.readFileSync(file, 'utf8'))) hits.push(path.relative(root, file));
  });
  walk(root);
  assert.deepStrictEqual(hits, []);
});
