// Order of 10/12/2026: a failed protein is tried again with more memory and
// soon, a run with hundreds of jobs does not fill the queue ahead of the other
// runs, and a job that cannot set its environment up is looked for again and
// put back in the queue instead of failing at once.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const plan = require('./msaPlan');
const runPlan = require('./featureRunPlan');
const createFeatureRuns = require('./featureRuns');
const siteConfig = require('./siteConfig');

const protein = (name, length = 1300) => ({ name, length, sequence: 'M' });
const result = (name, status, job_id) => ({ name, status, job_id, length: 1300, exit_code: 1, error: '' });

test('a protein that failed is sent back with twice, then four times, the memory, and no more', () => {
  assert.strictEqual(runPlan.memoryFor(65536, 0), 65536);
  assert.strictEqual(runPlan.memoryFor(65536, 1), 131072);
  assert.strictEqual(runPlan.memoryFor(65536, 2), 262144);
  assert.strictEqual(runPlan.memoryFor(65536, 7), 262144);
  const groups = runPlan.memoryGroups(
    [protein('A'), protein('B'), protein('C'), protein('D')],
    [result('B', 'failed', 1), result('C', 'oom', 1), result('C', 'failed', 2), result('D', 'ok', 1)]
  );
  assert.deepStrictEqual(groups.map(g => [g.failures, g.proteins.map(p => p.name)]), [[0, ['A', 'D']], [1, ['B']], [2, ['C']]]);
  // the memory the job asks Slurm for
  const mem = failures => runPlan.batchResources({ msa_mem: `${runPlan.memoryFor(plan.parseMemMB('64G'), failures)}M`, msa_time: '10:00:00', msa_cpus_per_task: 8 }, 1).mem;
  assert.deepStrictEqual([0, 1, 2].map(mem), ['65536M', '131072M', '262144M']);
});

test('a failed protein is sent again while the run goes on, once, unless it has failed three times', () => {
  const proteins = ['A', 'B', 'C', 'D'].map(n => protein(n));
  const jobs = [
    { id: 1, state: 'RUNNING', slurm_job_id: 11, names_json: '["A","B","C","D"]' }
  ];
  const results = [result('B', 'failed', 1), result('C', 'ok', 1)];
  const ask = (extra = {}) => runPlan.retryNow({ proteins, done: new Set(['C']), results, jobs, ...extra }).map(p => p.name);
  // B failed in a job that is still running the others: it is sent now
  assert.deepStrictEqual(ask(), ['B']);
  // a job sent since (waiting or queued) already holds it: not sent twice
  assert.deepStrictEqual(ask({ jobs: [...jobs, { id: 2, state: 'WAITING', names_json: '["B"]' }] }), []);
  assert.deepStrictEqual(ask({ jobs: [...jobs, { id: 2, state: 'PENDING', slurm_job_id: 12, names_json: '["B"]' }] }), []);
  // that job ended and it failed again: sent again (second failure)
  const again = [...results, result('B', 'failed', 2)];
  assert.deepStrictEqual(ask({ results: again, jobs: [...jobs, { id: 2, state: 'COMPLETED', slurm_job_id: 12, names_json: '["B"]' }] }), ['B']);
  // three failures: left to somebody
  assert.deepStrictEqual(ask({ results: [...again, result('B', 'failed', 3)] }), []);
  // a protein that is done is never sent
  assert.deepStrictEqual(ask({ done: new Set(['B', 'C']) }), []);
});

test('a job not sent yet keeps its run going, so it is neither lost nor started again by itself', () => {
  const run = { status: 'running' };
  const waiting = [{ id: 1, state: 'WAITING' }];
  assert.strictEqual(runPlan.runState(run, waiting, { left: 5, failed: 0 }, false), 'running');
  assert.strictEqual(runPlan.runState({ status: 'stopped' }, waiting, { left: 5, failed: 0 }, false), 'stopped');
});

// A stand-in for the database: only the job rows, filtered by run.
function fakeLibrary(jobCount, runs) {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'apfair-'));
  siteConfig.init({ getModuleConfig: () => ({ LIBRARY_DIR: library, GENETIC_DB_DIR: '/db' }) });
  const rows = [];
  let id = 0;
  for (const runId of runs) {
    for (let i = 0; i < jobCount; i += 1) {
      id += 1;
      const dir = path.join('precompute-runs', `run-${runId}-batch-${id}`);
      fs.mkdirSync(path.join(library, dir), { recursive: true });
      rows.push({ id, run_id: runId, user_id: 1, state: 'WAITING', run_dir: dir, slurm_job_id: null, message: '' });
    }
  }
  const conn = {
    query: async (sql, values) => {
      if (sql.startsWith('SELECT status')) return [{ status: 'running' }];
      if (sql.startsWith('SELECT * FROM alphapulldown_feature_jobs WHERE run_id')) return rows.filter(r => r.run_id === values[0]);
      if (sql.startsWith('UPDATE alphapulldown_feature_jobs SET state = ?, message = ?, slurm_job_id')) {
        Object.assign(rows.find(r => r.id === values[3]), { state: values[0], message: values[1], slurm_job_id: values[2] });
      } else if (sql.startsWith('UPDATE alphapulldown_feature_jobs SET state = ?, message')) {
        Object.assign(rows.find(r => r.id === values[2]), { state: values[0], message: values[1] });
      }
      return [];
    }
  };
  return { library, rows, conn };
}

test('a run puts only a window of jobs in the queue; the rest wait and follow as those start', async () => {
  const { library, rows, conn } = fakeLibrary(60, [1]);
  let slurmId = 100;
  const coreApi = { callModuleAsUser: async () => ({ ok: true, data: { jobId: ++slurmId } }) };
  const runs = createFeatureRuns(coreApi, fn => fn(conn));
  try {
    await runs.send(1);
    const count = state => rows.filter(r => r.state === state).length;
    assert.strictEqual(count('PENDING'), runPlan.QUEUE_WINDOW);
    assert.strictEqual(count('WAITING'), 60 - runPlan.QUEUE_WINDOW);
    // nothing more while they all wait
    await runs.send(1);
    assert.strictEqual(count('PENDING'), runPlan.QUEUE_WINDOW);
    // ten start: ten more go
    rows.filter(r => r.state === 'PENDING').slice(0, 10).forEach(r => { r.state = 'RUNNING'; });
    await runs.send(1);
    assert.strictEqual(count('PENDING'), runPlan.QUEUE_WINDOW);
    assert.strictEqual(count('RUNNING'), 10);
    assert.strictEqual(count('WAITING'), 60 - runPlan.QUEUE_WINDOW - 10);
  } finally {
    fs.rmSync(library, { recursive: true, force: true });
  }
});

test('another run\'s retries are not behind this run\'s hundreds of jobs: each run has its own window', async () => {
  const { library, rows, conn } = fakeLibrary(400, [3]);
  // run 1 has 8 retries to send
  for (let i = 0; i < 8; i += 1) {
    const dir = path.join('precompute-runs', `run-1-batch-${1000 + i}`);
    fs.mkdirSync(path.join(library, dir), { recursive: true });
    rows.push({ id: 1000 + i, run_id: 1, user_id: 1, state: 'WAITING', run_dir: dir, slurm_job_id: null, message: '' });
  }
  const order = [];
  const coreApi = { callModuleAsUser: async (u, m, method, route, opts) => { order.push(path.basename(opts.body.workDir)); return { ok: true, data: { jobId: order.length } }; } };
  const runs = createFeatureRuns(coreApi, fn => fn(conn));
  try {
    await runs.send(3);
    await runs.send(1);
    const queued = order.length;
    // what was in the queue ahead of run 1's last retry: at most one window of the big run
    assert.strictEqual(order.filter(d => d.startsWith('run-3-')).length, runPlan.QUEUE_WINDOW);
    assert.strictEqual(order.filter(d => d.startsWith('run-1-')).length, 8);
    assert.strictEqual(queued, runPlan.QUEUE_WINDOW + 8);
  } finally {
    fs.rmSync(library, { recursive: true, force: true });
  }
});

// The environment lines run alone, with a stand-in micromamba whose activation fails `failTimes` times.
function runEnvironment({ failTimes, service, restart = '0', missing = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apenv-'));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const program = path.join(dir, 'micromamba');
    fs.writeFileSync(program, [
      '#!/bin/sh',
      `echo 'micromamba() { n=$(cat ${dir}/n 2>/dev/null || echo 0); echo $((n+1)) > ${dir}/n; [ "$n" -ge ${failTimes} ]; }'`,
      ''
    ].join('\n'), { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'scontrol'), `#!/bin/sh\necho "$@" >> ${dir}/scontrol.txt\n`, { mode: 0o755 });
    const settings = { env_manager: 'micromamba', env_name: 'e', mamba_exe: missing ? path.join(dir, 'gone') : program, mamba_root: dir };
    const script = ['set -uo pipefail', ...plan.activationLines(settings, { requeue: service }), 'echo activated'].join('\n');
    const done = spawnSync('bash', ['-c', script], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, AP_ENV_RETRY_SLEEP: '0', SLURM_RESTART_COUNT: restart, SLURM_JOB_ID: '55' }
    });
    const requeued = fs.existsSync(path.join(dir, 'scontrol.txt')) ? fs.readFileSync(path.join(dir, 'scontrol.txt'), 'utf8').trim() : '';
    return { status: done.status, stdout: done.stdout, stderr: done.stderr, requeued };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a job whose environment is not ready at once looks again; one that never is goes back in the queue', { skip: process.platform === 'win32' }, () => {
  // fails twice, works the third time: no failure, no requeue
  const late = runEnvironment({ failTimes: 2, service: true });
  assert.strictEqual(late.status, 0, late.stderr);
  assert.match(late.stdout, /activated/);
  assert.strictEqual(late.requeued, '');
  // never: exit 7 as before, and in a service job put back in the queue
  const never = runEnvironment({ failTimes: 99, service: true });
  assert.strictEqual(never.status, 7);
  assert.match(never.stderr, /could not be activated/);
  assert.strictEqual(never.requeued, 'requeue 55');
  // a user's own job is not put back
  assert.strictEqual(runEnvironment({ failTimes: 99, service: false }).requeued, '');
  // after the third restart it stays failed
  assert.strictEqual(runEnvironment({ failTimes: 99, service: true, restart: '3' }).requeued, '');
  // program not found: same
  const gone = runEnvironment({ failTimes: 0, service: true, missing: true });
  assert.strictEqual(gone.status, 7);
  assert.strictEqual(gone.requeued, 'requeue 55');
});
