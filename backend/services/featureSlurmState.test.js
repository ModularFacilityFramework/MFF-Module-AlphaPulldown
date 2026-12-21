// What the page says about the Slurm jobs of a run is what Slurm has, whoever
// sent them: a batch whose own job was preempted and that a person sent again
// by hand is running, preemptions are counted with what they cost, and a job
// of the run no batch is tied to yet is listed apart.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const createFeatureRuns = require('./featureRuns');
const runPlan = require('./featureRunPlan');
const siteConfig = require('./siteConfig');

function setup() {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'apslurm-'));
  siteConfig.init({ getModuleConfig: () => ({ LIBRARY_DIR: library, GENETIC_DB_DIR: '/db' }) });
  const runDir = path.join('precompute-runs', 'run-1-batch-5');
  fs.mkdirSync(path.join(library, runDir), { recursive: true });
  const line = (i, status, job, node, start, seconds = 0) => `${i}\t1300\t${seconds}\t0\t${status}\t${start}\t0\t${node}\t${job}\n`;
  // job 14869 began protein 1 and was cut off; somebody's job 14920 began it again
  fs.writeFileSync(path.join(library, runDir, 'timings.tsv'), line(1, 'running', 14869, 'n1', 1000) + line(1, 'running', 14920, 'n2', 5000));
  const row = { id: 5, run_id: 1, user_id: 1, state: 'PREEMPTED', slurm_job_id: '14869', run_dir: runDir, names_json: '["P1","P2"]', message: '', ingested: 1, requeues: 0, preempted_since: 0, mode: 'features' };
  const attempts = [];
  const conn = {
    batch: async () => {},
    query: async (sql, values) => {
      if (sql.startsWith('SELECT status FROM alphapulldown_feature_runs')) return [{ status: 'running' }];
      if (sql.startsWith('SELECT * FROM alphapulldown_feature_jobs')) return [{ ...row }];
      if (sql.startsWith('SELECT * FROM alphapulldown_feature_attempts')) return attempts.map(a => ({ ...a }));
      if (sql.startsWith('UPDATE alphapulldown_feature_jobs SET slurm_job_id')) {
        [row.slurm_job_id, row.state] = values;
        row.ingested = 0;
      } else if (sql.startsWith('UPDATE alphapulldown_feature_jobs SET state')) [row.state, row.message, row.ingested, row.requeues, row.preempted_since] = values;
      if (sql.includes('INSERT INTO alphapulldown_feature_attempts')) {
        const [run_id, job_id, slurm_job_id, by_module, state, partition_name, node, started_at, ended_at, lost_seconds] = values;
        const at = attempts.find(a => a.job_id === job_id && a.slurm_job_id === slurm_job_id);
        if (at) Object.assign(at, { state, partition_name, node, started_at, ended_at, lost_seconds });
        else attempts.push({ run_id, job_id, slurm_job_id, by_module, state, partition_name, node, started_at, ended_at, lost_seconds });
      }
      return [];
    }
  };
  return { library, row, attempts, conn };
}

test('a batch a person sent again by hand is running, a preemption is counted with its cost, and a job no batch has is listed apart', async () => {
  const { library, row, attempts, conn } = setup();
  let queue = [
    { jobId: 14920, name: 'ap-features-1', state: 'RUNNING', partition: 'cpu', nodes: 'n2', startedAt: 5000 },
    { jobId: 14925, name: 'ap-features-1', state: 'PENDING', partition: 'cpu', nodes: null, startedAt: null },
    { jobId: 99, name: 'something-else', state: 'RUNNING', partition: 'cpu', nodes: 'n3', startedAt: 1 }
  ];
  const asked = [];
  const coreApi = {
    featureRefreshMs: 0,
    callModuleAsUser: async (user, moduleId, method, route, options) => {
      asked.push(`${method} ${route} ${options && options.params ? options.params.scope : ''}`.trim());
      if (route === '/external/queue') return { ok: true, data: { scope: 'all', jobs: queue } };
      if (route === '/external/jobs/14869') return { ok: true, data: { state: 'PREEMPTED', startedAt: 900, endedAt: 4000, restarts: 0 } };
      return { ok: false, status: 404, error: 'Unknown job' };
    }
  };
  const runs = createFeatureRuns(coreApi, fn => fn(conn));
  try {
    const seen = await runs.refresh(1, { now: true });
    assert.ok(asked.includes('GET /external/queue all'));
    // the batch is followed in the job that works on it now
    assert.deepStrictEqual([row.slurm_job_id, row.state, row.ingested], ['14920', 'RUNNING', 0]);
    assert.deepStrictEqual(seen.unassigned.map(u => [u.jobId, u.state]), [['14925', 'PENDING']]);
    // 14869 stays on record as the module's own job, preempted, with the 3000 s of searching it lost
    const old = attempts.find(a => a.slurm_job_id === '14869');
    assert.deepStrictEqual([old.by_module, old.state, old.lost_seconds], [1, 'PREEMPTED', 3000]);
    const hand = attempts.find(a => a.slurm_job_id === '14920');
    assert.deepStrictEqual([hand.by_module, hand.state, hand.partition_name, hand.node], [0, 'RUNNING', 'cpu', 'n2']);
    const counts = runPlan.jobCounts(seen.jobs, { attempts: seen.attempts, unassigned: seen.unassigned });
    assert.deepStrictEqual([counts.running, counts.queued, counts.preempted, counts.lostSeconds, counts.byHand, counts.unassigned], [1, 1, 1, 3000, 2, 1]);
    // a run with only a job no batch has is not idle: nothing may be sent on top of it
    assert.strictEqual(runPlan.runState({ status: 'running' }, [{ state: 'PREEMPTED', slurm_job_id: '1' }], { left: 2, failed: 0 }, false, 1), 'running');
    assert.strictEqual(runPlan.runState({ status: 'running' }, [{ state: 'PREEMPTED', slurm_job_id: '1' }], { left: 2, failed: 0 }, false, 0), 'interrupted');
    // the batches still open say where they stand
    const lengths = new Map([['P1', 1300], ['P2', 1300]]);
    const [batch] = runPlan.openBatches({ jobs: seen.jobs, attempts: seen.attempts, done: new Set(), results: [], lengths, forLength: () => ({ seconds: 3000 }) });
    assert.deepStrictEqual([batch.state, batch.slurmJobId, batch.byHand, batch.preempted, batch.lostSeconds, batch.left, batch.expectedSeconds], ['RUNNING', '14920', true, 1, 3000, 2, 3000]);

    // the hand-sent job ends preempted too: the batch has ended and says so (not "put back in the queue")
    queue = [];
    const answers = { '/external/job-state/14920': { state: 'PREEMPTED', startedAt: 4900, endedAt: 8000 } };
    coreApi.callModuleAsUser = async (user, moduleId, method, route) => {
      if (route === '/external/queue') return { ok: true, data: { jobs: queue } };
      return answers[route] ? { ok: true, data: answers[route] } : { ok: false, status: 404, error: 'Unknown job' };
    };
    const after = await runs.refresh(1, { now: true });
    assert.deepStrictEqual([row.state, row.ingested], ['PREEMPTED', 1]);
    assert.deepStrictEqual(runPlan.jobCounts(after.jobs, { attempts: after.attempts, unassigned: after.unassigned }).preempted, 2);
  } finally {
    siteConfig.init({ getModuleConfig: () => ({}) });
    fs.rmSync(library, { recursive: true, force: true });
  }
});

test('stopping a run does not try to cancel a job somebody sent by hand', async () => {
  const { library, row, attempts, conn } = setup();
  Object.assign(row, { slurm_job_id: '14920', state: 'PENDING', ingested: 0 });
  attempts.push({ run_id: 1, job_id: 5, slurm_job_id: '14920', by_module: 0, state: 'PENDING' });
  const called = [];
  const runs = createFeatureRuns({ featureRefreshMs: 0, callModuleAsUser: async (...args) => { called.push(args[3]); return args[3] === '/external/queue' ? { ok: true, data: { jobs: [{ jobId: 14920, name: 'x', state: 'PENDING' }] } } : { ok: true, data: {} }; } }, fn => fn(conn));
  try {
    const failures = await runs.cancel(1);
    assert.deepStrictEqual(called.filter(route => /cancel/.test(route)), []);
    assert.match(failures[0], /job 14920 was sent by hand/);
  } finally {
    siteConfig.init({ getModuleConfig: () => ({}) });
    fs.rmSync(library, { recursive: true, force: true });
  }
});

test('a job Slurm stopped for other work is sent again as a new job, its batch kept; a failure is not', async () => {
  for (const [slurmState, expected] of [['PREEMPTED', 'WAITING'], ['NODE_FAIL', 'WAITING'], ['FAILED', 'FAILED'], ['CANCELLED', 'CANCELLED']]) {
    const { library, row, attempts, conn } = setup();
    Object.assign(row, { slurm_job_id: '14869', state: 'RUNNING', ingested: 0 });
    attempts.push({ run_id: 1, job_id: 5, slurm_job_id: '14869', by_module: 1, state: 'RUNNING', lost_seconds: 0 });
    const events = [];
    const inner = conn.query;
    conn.query = async (sql, values) => {
      if (sql.includes('INTO alphapulldown_feature_events')) events.push(values);
      return inner(sql, values);
    };
    const coreApi = {
      featureRefreshMs: 0,
      callModuleAsUser: async (user, moduleId, method, route) => {
        if (route === '/external/queue') return { ok: true, data: { jobs: [] } };
        return { ok: true, data: { state: slurmState, startedAt: 900, endedAt: 4000 } };
      }
    };
    try {
      await createFeatureRuns(coreApi, fn => fn(conn)).refresh(1, { now: true });
      assert.deepStrictEqual([slurmState, row.state, row.ingested], [slurmState, expected, expected === 'WAITING' ? 0 : 1]);
      assert.strictEqual(events.length, expected === 'WAITING' ? 1 : 0);
      assert.strictEqual(attempts.find(a => a.slurm_job_id === '14869').state, slurmState);
    } finally {
      siteConfig.init({ getModuleConfig: () => ({}) });
      fs.rmSync(library, { recursive: true, force: true });
    }
  }
});

test('the jobs are made, and so sent, shortest proteins first', () => {
  const proteins = Array.from({ length: 120 }, (_, i) => ({ name: `P${i}`, length: 999 - ((i * 37) % 997) }));
  const made = runPlan.batches(proteins);
  const flat = made.flat().map(p => p.length);
  assert.deepStrictEqual(flat, flat.slice().sort((a, b) => a - b));
  assert.strictEqual(made.length, 12);
  assert.ok(made[0].every(p => p.length <= made[1][0].length));
  // a few proteins: one job each, still shortest first
  assert.deepStrictEqual(runPlan.batches([{ name: 'B', length: 500 }, { name: 'A', length: 20 }]).map(b => b[0].name), ['A', 'B']);
});

test('a preempted batch read to its end and never sent again is sent when no later batch holds its proteins', async () => {
  for (const later of [false, true]) {
    const { library, row, attempts, conn } = setup();
    Object.assign(row, { slurm_job_id: '14869', state: 'PREEMPTED', ingested: 1, preempted_since: 1 });
    attempts.push({ run_id: 1, job_id: 5, slurm_job_id: '14869', by_module: 1, state: 'PREEMPTED', lost_seconds: 0, ended_at: new Date(4000000) });
    const inner = conn.query;
    conn.query = async (sql, values) => {
      // a Resume since then made a batch of the same proteins
      if (later && sql.startsWith('SELECT * FROM alphapulldown_feature_jobs')) return [{ ...row }, { ...row, id: 9, state: 'WAITING', slurm_job_id: null, ingested: 0, run_dir: 'precompute-runs/run-1-batch-9' }];
      return inner(sql, values);
    };
    const coreApi = { featureRefreshMs: 0, callModuleAsUser: async (user, moduleId, method, route) => (route === '/external/queue' ? { ok: true, data: { jobs: [] } } : { ok: true, data: { state: 'PREEMPTED' } }) };
    try {
      await createFeatureRuns(coreApi, fn => fn(conn)).refresh(1, { now: true });
      assert.deepStrictEqual([later, row.state], [later, later ? 'PREEMPTED' : 'WAITING']);
    } finally {
      siteConfig.init({ getModuleConfig: () => ({}) });
      fs.rmSync(library, { recursive: true, force: true });
    }
  }
});

test('stopping a run cancels a job that is still pending in Slurm, and never one that is running', async () => {
  for (const [state, cancelled] of [['PENDING', true], ['RUNNING', false]]) {
    const { library, row, attempts, conn } = setup();
    Object.assign(row, { slurm_job_id: '14930', state, ingested: 0 });
    attempts.push({ run_id: 1, job_id: 5, slurm_job_id: '14930', by_module: 1, state });
    const called = [];
    const runs = createFeatureRuns({ featureRefreshMs: 0, callModuleAsUser: async (user, moduleId, method, route) => {
      called.push(route);
      return route === '/external/queue' ? { ok: true, data: { jobs: [{ jobId: 14930, name: 'x', state }] } } : { ok: true, data: {} };
    } }, fn => fn(conn));
    try {
      await runs.cancel(1);
      assert.strictEqual(called.some(route => /14930\/cancel/.test(route)), cancelled, state);
    } finally {
      siteConfig.init({ getModuleConfig: () => ({}) });
      fs.rmSync(library, { recursive: true, force: true });
    }
  }
});

test('stopping a run with all set also cancels a running job, with a plain cancel', async () => {
  const { library, row, attempts, conn } = setup();
  Object.assign(row, { slurm_job_id: '14940', state: 'RUNNING', ingested: 0 });
  attempts.push({ run_id: 1, job_id: 5, slurm_job_id: '14940', by_module: 1, state: 'RUNNING' });
  const calls = [];
  const runs = createFeatureRuns({ featureRefreshMs: 0, callModuleAsUser: async (user, moduleId, method, route, opts) => {
    calls.push({ route, opts });
    return route === '/external/queue' ? { ok: true, data: { jobs: [{ jobId: 14940, name: 'x', state: 'RUNNING' }] } } : { ok: true, data: {} };
  } }, fn => fn(conn));
  try {
    await runs.cancel(1, { all: true });
    const cancel = calls.find(c => /14940\/cancel/.test(c.route));
    assert.ok(cancel);
    assert.equal(cancel.opts, undefined);
  } finally {
    siteConfig.init({ getModuleConfig: () => ({}) });
    fs.rmSync(library, { recursive: true, force: true });
  }
});
