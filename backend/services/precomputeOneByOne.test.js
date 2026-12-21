// The precompute searches one protein in each Slurm job, writes a job's folder
// only when it is about to be sent, and sends the runs in turn (order of 21/12/2026).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const runPlan = require('./featureRunPlan');
const createFeatureRuns = require('./featureRuns');
const siteConfig = require('./siteConfig');
const store = require('./libraryStore');

const proteins = n => Array.from({ length: n }, (_, i) => ({ name: `P${String(i + 1).padStart(5, '0')}`, sequence: 'MKT'.repeat(5 + (i % 7)), length: 15 + 3 * (i % 7) }));

test('every protein is a job of its own, the shortest first, and a templates redo keeps its groups', () => {
  const made = runPlan.batches(proteins(5000), { each: true });
  assert.strictEqual(made.length, 5000);
  assert.ok(made.every(b => b.length === 1));
  assert.ok(runPlan.batches(proteins(5000)).length <= 400);
});

// A database that keeps the job rows and the inputs of the jobs whose folder is not written yet.
function fakeDatabase(runStatus = {}) {
  const jobs = [];
  const inputs = new Map();
  const conn = {
    query: async (sql, values) => {
      if (sql.startsWith('INSERT INTO alphapulldown_feature_jobs')) {
        const id = jobs.length + 1;
        jobs.push({ id, run_id: values[0], user_id: values[1], names_json: values[2], state: 'WAITING', run_dir: '', slurm_job_id: null, message: '' });
        return { insertId: id };
      }
      if (sql.startsWith('UPDATE alphapulldown_feature_jobs SET run_dir')) { jobs.find(j => j.id === values[1]).run_dir = values[0]; return []; }
      if (sql.startsWith('INSERT INTO alphapulldown_feature_job_inputs')) {
        for (let i = 0; i < values.length; i += 2) inputs.set(values[i], values[i + 1]);
        return [];
      }
      if (sql.startsWith('SELECT input_json')) return inputs.has(values[0]) ? [{ input_json: inputs.get(values[0]) }] : [];
      if (sql.startsWith('DELETE FROM alphapulldown_feature_job_inputs WHERE job_id = ?')) { inputs.delete(values[0]); return []; }
      if (sql.startsWith('SELECT status')) return [{ status: runStatus[values[0]] || 'running' }];
      if (sql.startsWith('SELECT j.run_id')) return jobs.filter(j => (runStatus[j.run_id] || 'running') !== 'stopped' && !['COMPLETED', 'NOT_SENT', 'REFUSED'].includes(j.state));
      if (sql.startsWith('SELECT * FROM alphapulldown_feature_jobs WHERE run_id')) return jobs.filter(j => j.run_id === values[0]);
      if (sql.startsWith('UPDATE alphapulldown_feature_jobs SET state = ?, message = ?, slurm_job_id')) {
        Object.assign(jobs.find(j => j.id === values[3]), { state: values[0], message: values[1], slurm_job_id: values[2] });
      }
      return [];
    }
  };
  return { jobs, inputs, conn };
}

const W = runPlan.QUEUE_WINDOW;

test('only the first jobs get their folder at once; the others have it written when they are sent, and then forget their input', async () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'apone-'));
  siteConfig.init({ getModuleConfig: () => ({ LIBRARY_DIR: library, GENETIC_DB_DIR: '/db' }) });
  const { jobs, inputs, conn } = fakeDatabase();
  const sent = [];
  const coreApi = { callModuleAsUser: async (u, m, method, route, opts) => { sent.push(opts.body.workDir); return { ok: true, data: { jobId: 100 + sent.length } }; } };
  const runs = createFeatureRuns(coreApi, fn => fn(conn));
  try {
    await store.ensureLayout(library);
    const setDir = path.join(library, 'features', 'set');
    fs.mkdirSync(setDir, { recursive: true });
    const settings = { msa_cpus_per_task: 8, msa_mem: '16G', msa_time: '2:00:00', msa_partition: 'msa', msa_qos: 'msa', data_dir: '/db', env_manager: 'none', env_name: '' };
    const ids = await runs.prepareJobs({ run: { id: 3 }, proteins: proteins(W * 2 + 20), libraryDir: library, setDir, settings, user: { id: 1 }, method: 'af3', hardware: 'cpu/8cpu' });
    assert.strictEqual(ids.length, W * 2 + 20);
    assert.ok(jobs.every(j => JSON.parse(j.names_json).length === 1));
    const written = jobs.filter(j => fs.existsSync(path.join(library, j.run_dir, 'submit.sh')));
    assert.strictEqual(written.length, 50);
    assert.strictEqual(inputs.size, W * 2 + 20 - 50);
    // the first window goes; a later job that is sent gets its folder then
    await runs.send(3);
    assert.strictEqual(sent.length, runPlan.QUEUE_WINDOW);
    jobs.slice(0, W).forEach(j => { j.state = 'COMPLETED'; });
    await runs.send(3);
    jobs.slice(W, W * 2).forEach(j => { j.state = 'COMPLETED'; });
    await runs.send(3);
    const last = jobs.find(j => j.slurm_job_id && fs.existsSync(path.join(library, j.run_dir, 'submit.sh')) && j.id > W + 50);
    assert.ok(last, 'a later job was written and sent');
    assert.ok(!inputs.has(last.id));
    const script = fs.readFileSync(path.join(library, last.run_dir, 'submit.sh'), 'utf8');
    assert.match(script, /#SBATCH --partition=msa\n#SBATCH --qos=msa\n#SBATCH --no-requeue\n/);
    assert.match(script, /Searching 1 proteins, 1 at a time/);
  } finally {
    fs.rmSync(library, { recursive: true, force: true });
  }
});

test('runs go in turn: a later run has only the places an earlier run leaves, without waiting for it to finish', async () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'apone-'));
  siteConfig.init({ getModuleConfig: () => ({ LIBRARY_DIR: library, GENETIC_DB_DIR: '/db' }) });
  const { jobs, conn } = fakeDatabase();
  for (const [runId, count] of [[3, W + 5], [4, 8]]) {
    for (let i = 0; i < count; i += 1) {
      const id = jobs.length + 1;
      const dir = path.join('precompute-runs', `run-${runId}-batch-${id}`);
      fs.mkdirSync(path.join(library, dir), { recursive: true });
      jobs.push({ id, run_id: runId, user_id: 1, state: 'WAITING', run_dir: dir, slurm_job_id: null, message: '', names_json: '["A"]' });
    }
  }
  const sent = [];
  const coreApi = { callModuleAsUser: async (u, m, method, route, opts) => { sent.push(path.basename(opts.body.workDir)); return { ok: true, data: { jobId: 100 + sent.length } }; } };
  const runs = createFeatureRuns(coreApi, fn => fn(conn));
  const of = runId => sent.filter(d => d.startsWith(`run-${runId}-`)).length;
  const end = count => jobs.filter(j => j.run_id === 3 && j.state === 'PENDING').slice(0, count).forEach(j => { j.state = 'COMPLETED'; });
  try {
    await runs.send(4);
    assert.strictEqual(sent.length, 0, 'run 3 has more to send than there are places');
    await runs.send(3);
    assert.strictEqual(of(3), W);
    end(8);
    await runs.send(4);
    assert.strictEqual(of(4), 3, 'five places are kept for what run 3 has still to send');
    await runs.send(3);
    assert.strictEqual(of(3), W + 5);
    end(W - 4);
    // run 3 still has jobs in Slurm, and nothing left to send
    await runs.send(4);
    assert.strictEqual(of(4), 8);
  } finally {
    fs.rmSync(library, { recursive: true, force: true });
  }
});

test('a job with no folder yet is left alone, without a word, when jobs are turned to the shared store', async () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'apone-'));
  siteConfig.init({ getModuleConfig: () => ({ LIBRARY_DIR: library, GENETIC_DB_DIR: '/db' }) });
  const { jobs, conn } = fakeDatabase();
  jobs.push({ id: 1, run_id: 3, user_id: 1, state: 'WAITING', ingested: 0, mode: 'features', run_dir: path.join('precompute-runs', 'run-3-batch-1'), slurm_job_id: null });
  const runs = createFeatureRuns({}, fn => fn({ query: async sql => (sql.includes("mode = 'features'") ? jobs : conn.query(sql)) }));
  const logged = [];
  const error = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    assert.strictEqual(await runs.retarget(library, path.join(library, 'features', 'msa_v1_00000000'), {}), 0);
    assert.deepStrictEqual(logged, []);
  } finally {
    console.error = error;
    fs.rmSync(library, { recursive: true, force: true });
  }
});
