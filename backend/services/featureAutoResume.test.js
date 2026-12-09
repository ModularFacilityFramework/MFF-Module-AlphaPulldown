// A precompute batch whose protein fails keeps its others and ends well; a run
// that stopped with proteins left is started again by itself, with limits.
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
const ask = extra => runPlan.autoResume({ runStatus: 'running', state: 'interrupted', proteins: names(5), done: new Set(['P1']), results: [], events: [], ...extra });

test('a run that ended with proteins left is started again with the ones not done', () => {
  const again = ask({ results: [result('P2', 'interrupted'), result('P3', 'failed')] });
  assert.strictEqual(again.resume, true);
  assert.deepStrictEqual(again.names.map(p => p.name), ['P2', 'P3', 'P4', 'P5']);
});

test('nothing is started again for a run that is going, finished or was stopped by somebody', () => {
  assert.strictEqual(ask({ state: 'running' }).resume, false);
  assert.strictEqual(ask({ state: 'finished' }).resume, false);
  assert.strictEqual(ask({ runStatus: 'stopped' }).resume, false);
});

test('a protein that failed three times is left out and listed with its reason', () => {
  const results = [result('P2', 'failed', 1), result('P2', 'failed', 2), result('P2', 'failed', 3), result('P3', 'failed', 1)];
  const again = ask({ results });
  assert.deepStrictEqual(again.names.map(p => p.name), ['P3', 'P4', 'P5']);
  const { counts, failed } = runPlan.counts(names(5).map(p => p.name), new Set(['P1']), results, new Set());
  assert.strictEqual(counts.failed, 2);
  assert.deepStrictEqual(failed.map(f => [f.name, f.attempts, f.gaveUp]), [['P2', 3, true], ['P3', 1, false]]);
  assert.strictEqual(failed[0].error, 'Jackhmmer failed');
  // only given-up proteins left: no restart
  const only = runPlan.autoResume({ runStatus: 'running', state: 'interrupted', proteins: [{ name: 'P2' }], done: new Set(), results: results.slice(0, 3), events: [] });
  assert.strictEqual(only.resume, false);
  assert.match(only.reason, /failed repeatedly/);
});

test('it gives up after three restarts in a row that brought no new feature', () => {
  const event = done => ({ action: 'auto-resumed', detail: `4 proteins to do; done ${done}` });
  assert.strictEqual(ask({ events: [event(1), event(1)] }).resume, true);
  const stuck = ask({ events: [event(1), event(1), event(1)] });
  assert.strictEqual(stuck.resume, false);
  assert.match(stuck.reason, /3 times without a new feature/);
  // progress in between (done was 0 before the last restart) starts the count again
  assert.strictEqual(ask({ events: [event(1), event(1), event(0), event(1)] }).resume, true);
  // somebody pressing Resume ends the count
  assert.strictEqual(ask({ events: [{ action: 'resumed', detail: '' }, event(1), event(1), event(1)] }).resume, true);
});
