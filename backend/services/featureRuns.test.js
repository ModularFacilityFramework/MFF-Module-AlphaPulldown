// The precompute service's job folders (the shared library's precompute-runs/,
// the backend's alone) and the sets they publish into (shared by everyone).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const createFeatureRuns = require('./featureRuns');
const runPlan = require('./featureRunPlan');
const siteConfig = require('./siteConfig');
const store = require('./libraryStore');
const paths = require('./libraryPaths');
const { today } = require('./dates');
const { isDay, load } = require('./serviceSettings');
const { normalizeSettings } = require('../routes/settingsRoutes');

const KEY = 'UP000000625_2026_04_all_v1_0123abcd';

// every file and folder under `dir`, itself included
function everything(dir) {
  const info = fs.lstatSync(dir);
  return [{ path: dir, info }, ...(info.isDirectory() ? fs.readdirSync(dir).flatMap(n => everything(path.join(dir, n))) : [])];
}

// features/ and the sets in it are the only places others write
const shared = (library, file) => file === path.join(library, 'features') || file.startsWith(path.join(library, 'features') + path.sep);

test('a job folder is in precompute-runs/, only features/ is writable by others, and it is sent as a precompute job', async () => {
  const before = process.umask(0o002);
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'apfeat-'));
  siteConfig.init({ getModuleConfig: () => ({ LIBRARY_DIR: library, GENETIC_DB_DIR: '/db' }) });
  const sent = [];
  const rows = [];
  const conn = {
    query: async (sql, values) => {
      if (sql.startsWith('INSERT INTO alphapulldown_feature_jobs')) rows.push({ id: 7, run_id: 3, user_id: 1, state: 'WAITING', run_dir: '' });
      if (sql.startsWith('UPDATE alphapulldown_feature_jobs SET run_dir')) [rows[0].run_dir] = values;
      if (sql.startsWith('UPDATE alphapulldown_feature_jobs SET state')) [rows[0].state] = values;
      if (sql.startsWith('SELECT status')) return [{ status: 'running' }];
      if (sql.includes('feature_job_inputs') || sql.includes('JOIN alphapulldown_feature_runs')) return [];
      if (sql.startsWith('SELECT * FROM alphapulldown_feature_jobs')) return rows;
      return { insertId: 7 };
    }
  };
  const coreApi = { callModuleAsUser: async (...args) => { sent.push(args); return { ok: false, status: 403, data: { message: 'No such job kind here.' } }; } };
  const runs = createFeatureRuns(coreApi, fn => fn(conn));
  try {
    await store.ensureLayout(library);
    fs.chmodSync(path.join(library, 'features'), 0o2775); // as a site may have left it
    const setDir = await store.ensureFeatureSet(library, KEY, { proteome: {}, config: {} }, { service: true });
    const settings = await load({ query: async () => [] }, '2026-12-04');
    assert.strictEqual(settings.msa_partition, 'msa,msa-gpu2,msa-gpu5,msa-gpu6');
    const ids = await runs.prepareJobs({
      run: { id: 3, set_key: KEY }, proteins: [{ name: 'P1', sequence: 'mkt', length: 3 }], libraryDir: library, setDir, settings, user: { id: 1 }, method: 'af3', hardware: 'cpu/8cpu'
    });
    assert.deepStrictEqual(ids, [7]);
    assert.strictEqual(rows[0].run_dir, path.join('precompute-runs', 'run-3-batch-7'));
    const dir = path.join(library, rows[0].run_dir);
    const script = fs.readFileSync(path.join(dir, 'submit.sh'), 'utf8');
    assert.match(script, /#SBATCH --partition=msa,msa-gpu2,msa-gpu5,msa-gpu6\n#SBATCH --qos=msa\n#SBATCH --no-requeue\n/);
    assert.match(script, /umask 022/);
    assert.match(script, /! -O "\$dir"/);
    assert.ok(!script.includes('--mail-user'));
    const one = fs.readFileSync(path.join(dir, 'run_one.sh'), 'utf8');
    assert.match(one, /ln -T -- /);
    assert.match(one, /mine\(\) .*-O "\$1"/);
    assert.ok(!one.includes('flock') && !one.includes('.lock"; then\n    echo "Your account'));
    const index = JSON.parse(fs.readFileSync(path.join(dir, 'index', '1.json'), 'utf8'));
    assert.deepStrictEqual([index.sequence, index.search, index.templates], ['MKT', 'database', true]);

    for (const { path: file, info } of everything(library)) {
      if (!shared(library, file)) assert.strictEqual(info.mode & 0o022, 0, `${file} is writable by others`);
    }
    const mode = (...parts) => fs.statSync(path.join(...parts)).mode & 0o7777;
    assert.deepStrictEqual(
      [mode(library, 'features'), mode(setDir), mode(setDir, 'index'), mode(setDir, '.locks'), mode(setDir, '.locks', 'set.lock'), mode(setDir, 'set.json')],
      [0o3775, 0o3775, 0o3775, 0o2775, 0o664, 0o644]
    );

    assert.deepStrictEqual(await runs.launch(3), { refused: 'No such job kind here.' });
    const [userId, moduleId, method, route, options] = sent[0];
    assert.deepStrictEqual([userId, moduleId, method, route], [1, 'slurm', 'POST', '/external/jobs']);
    assert.deepStrictEqual(options.body, { workDir: fs.realpathSync(dir), jobName: 'ap-features-3', kind: 'precompute' });
    assert.strictEqual(rows[0].state, 'REFUSED');
  } finally {
    process.umask(before);
    siteConfig.init({ getModuleConfig: () => ({}) });
    fs.rmSync(library, { recursive: true, force: true });
  }
});

test('the service writes into no set that is a link', async () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'apfeat-'));
  try {
    await store.ensureLayout(library);
    const elsewhere = path.join(library, 'features', 'other');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(library, 'features', KEY));
    await assert.rejects(store.ensureFeatureSet(library, KEY, {}, { service: true }), /was not made by MFF/);
  } finally {
    fs.rmSync(library, { recursive: true, force: true });
  }
});

test('a job an earlier version sent from a workspace is still followed there', async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'apws-'));
  const runDir = path.join('module-AlphaPulldown', 'features-runs', 'run-1', 'batch-412');
  fs.mkdirSync(path.join(workspace, runDir), { recursive: true });
  fs.writeFileSync(path.join(workspace, runDir, 'timings.tsv'), '1\t300\t0\t0\trunning\t1\t0\tnode1\t12660\n');
  const row = { id: 412, run_id: 1, user_id: 1, state: 'PENDING', slurm_job_id: '12660', run_dir: runDir, names_json: '["P1"]', message: '', ingested: 0 };
  const results = [];
  const conn = {
    query: async (sql, values) => {
      if (sql.startsWith('SELECT * FROM alphapulldown_feature_jobs')) return [row];
      if (sql.includes('INSERT INTO alphapulldown_feature_results')) results.push([values[2], values[4]]);
      if (sql.startsWith('SELECT name, status')) return [];
      return [];
    }
  };
  const coreApi = {
    callModuleAsUser: async () => ({ ok: true, data: { state: 'RUNNING' } }),
    getUserWorkspacePathForUserId: async () => ({ active: true, path: workspace })
  };
  try {
    await createFeatureRuns(coreApi, fn => fn(conn)).refresh(1);
    assert.deepStrictEqual(results, [['P1', 'running']]);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('the progress line counts each protein once, and the jobs apart', () => {
  const read = name => fs.readFileSync(path.join(__dirname, '../../frontend/utils', name), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  // eslint-disable-next-line no-new-func
  const { progressText } = new Function(`const count = n => Number(n).toLocaleString('en-GB');\n${read('featureRuns.js')}\nreturn { progressText };`)();
  const live = Array.from({ length: 196 }, (_, i) => ({
    state: i < 41 ? 'RUNNING' : 'PENDING', slurm_job_id: String(i + 1), names_json: JSON.stringify(Array(28).fill('P'))
  }));
  const jobs = runPlan.jobCounts([...live, { state: 'NOT_SENT', slurm_job_id: null, names_json: '["P"]' }]);
  assert.deepStrictEqual(jobs, { total: 197, waiting: 0, running: 41, queued: 155, unassigned: 0, byHand: 0, preempted: 0, lastPreemptedAt: null, lostSeconds: 0, requeued: 0, perJob: 28 });
  // 16 jobs have named their protein, the other running ones are starting up
  const run = { state: 'running', counts: { total: 5462, done: 0, running: 16, failed: 0, left: 5446 }, jobs };
  assert.strictEqual(progressText(run),
    'Features running. Proteins: 0 done, 41 in progress, 5,421 waiting, 0 failed · SLURM jobs: 41 running, 155 queued (each job does about 28 proteins)');
  const stopped = { state: 'stopped', counts: { total: 20, done: 5, running: 0, failed: 1, left: 14 }, jobs: runPlan.jobCounts([]) };
  assert.strictEqual(progressText(stopped), 'Features cancelled. Proteins: 5 done, 14 left, 1 failed');
});

test('the end of a run follows the jobs, their proteins and the measured times', () => {
  const ok = (name, length, seconds) => ({ job_id: 9, name, length, seconds, status: 'ok' });
  // nine done: still the guess, or what earlier runs took
  const nine = Array.from({ length: 9 }, (_, i) => ok(`D${i}`, 100, 60));
  assert.deepStrictEqual([runPlan.expectedTimes(nine, null).basis, runPlan.expectedTimes(nine, null).secondsFor(100)], ['guess', 900]);
  assert.deepStrictEqual([runPlan.expectedTimes(nine, 300).basis, runPlan.expectedTimes(nine, 300).secondsFor(100)], ['earlier', 300]);
  // enough done: the middle time of the done proteins nearest that length (and nobody else's)
  const many = [...nine, ok('E', 100, 60), ...[400, 500, 9000].map((s, i) => ok(`L${i}`, 700, s))];
  const times = runPlan.expectedTimes(many, 300);
  assert.deepStrictEqual([times.basis, times.measured, times.secondsFor(200), times.secondsFor(800)], ['run', 13, 60, 400]);
  // a long protein is not timed from the many short ones: 1300 residues take what the longest done ones took
  const spreadOut = [...Array.from({ length: 40 }, (_, i) => ok(`S${i}`, 100 + i, 600)), ...Array.from({ length: 12 }, (_, i) => ok(`T${i}`, 1100 + 20 * i, 3000 + 60 * i))];
  const byLength = runPlan.expectedTimes(spreadOut, null);
  assert.strictEqual(byLength.perProtein, 600); // the middle of all of them says nothing about a long one
  assert.deepStrictEqual([byLength.secondsFor(150), byLength.secondsFor(1300) > 3000, byLength.secondsFor(1300) < 3800], [600, true, true]);
  assert.deepStrictEqual(byLength.forLength(1300), { seconds: byLength.secondsFor(1300), from: 6, low: 1220, high: 1320 });

  const jobs = [
    { id: 1, state: 'RUNNING', slurm_job_id: '1', names_json: '["A","B","DONE"]' },
    { id: 2, state: 'RUNNING', slurm_job_id: '2', names_json: '["C"]' },
    { id: 3, state: 'PENDING', slurm_job_id: '3', names_json: '["E","F"]' },
    { id: 4, state: 'COMPLETED', slurm_job_id: '4', names_json: '["G"]' }
  ];
  const lengths = new Map(['A', 'B', 'C', 'DONE', 'E', 'F', 'G'].map(n => [n, 100]));
  const now = Date.parse('2026-12-04T22:00:00Z');
  const results = [{ job_id: 1, name: 'A', status: 'running', started_at: new Date(now - 40000) }];
  const work = runPlan.openWork(jobs, new Set(['DONE']), results, lengths, now);
  assert.deepStrictEqual(work.map(j => [j.running, j.proteins.length]), [[true, 2], [true, 1], [false, 2]]);
  assert.strictEqual(work[0].proteins[0].spent, 40);
  // two at once: job 1 needs 20 + 60, job 2 needs 60, job 3 follows job 2
  assert.strictEqual(runPlan.timeLeft(work, 2, () => 60), 180);
  assert.strictEqual(runPlan.jobsAtOnce(work, 8, 800), 2);
  const waiting = work.map(j => ({ ...j, running: false }));
  assert.deepStrictEqual([runPlan.jobsAtOnce(waiting, 8, 16), runPlan.jobsAtOnce(waiting, 8, 0), runPlan.jobsAtOnce(waiting, 8, null)], [2, 1, 3]);
});

test('elapsed time and the estimate are written in words', () => {
  const read = fs.readFileSync(path.join(__dirname, '../../frontend/utils/featureRuns.js'), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  // eslint-disable-next-line no-new-func
  const { hoursMinutes, estimateNote } = new Function(`const count = n => String(n);\n${read}\nreturn { hoursMinutes, estimateNote };`)();
  assert.deepStrictEqual([30, 840, 8040, 97200].map(hoursMinutes), ['less than 1 min', '14 min', '2 h 14 min', '1 d 3 h']);
  const base = { perProtein: 900, needed: 10, measured: 3, atOnce: 41 };
  assert.match(estimateNote({ ...base, basis: 'guess' }), /^Still the initial guess \(15 min per protein.*once 10 proteins are done \(3 so far\)\. Assumes 41 jobs run at once\.$/);
  assert.match(estimateNote({ ...base, basis: 'run', measured: 120, byLength: [{ length: 1300, seconds: 3000, from: 30, low: 1100, high: 1500 }] }),
    /^From the times of the 120 proteins searched in this run: a protein is timed from the done ones nearest its length \(1300 residues: about 50 min, from 30 done between 1100 and 1500 residues\)\./);
});

test('the service and users\' jobs fill the same set', () => {
  const build = { upid: 'UP000000625', release: '2026_04', subset: 'all', tag: 'v1', format: 'af3_json', maxTemplateDate: '2026-12-04', dataDir: '/db' };
  // (the name 0.1.64's runs gave their sets, so they can be resumed)
  assert.match(paths.featureSetKey(build), /^UP000000625_2026_04_all_v1_[0-9a-f]{8}$/);
});

test('a run whose jobs were all turned down never started', () => {
  const refused = [{ state: 'REFUSED', slurm_job_id: null }, { state: 'NOT_SENT', slurm_job_id: null }];
  assert.strictEqual(runPlan.neverStarted({ status: 'running' }, refused, [], false), true);
  assert.strictEqual(runPlan.neverStarted({ status: 'running' }, refused, [], true), false);
  assert.strictEqual(runPlan.neverStarted({ status: 'stopped' }, refused, [], false), false);
  assert.strictEqual(runPlan.neverStarted({ status: 'running' }, [{ state: 'UNKNOWN', slurm_job_id: null }], [], false), false);
  assert.strictEqual(runPlan.neverStarted({ status: 'running' }, [...refused, { state: 'FAILED', slurm_job_id: '9' }], [], false), false);
});

test('the template date is today unless one was chosen', () => {
  for (const value of ['', '2050-01-01', undefined]) assert.strictEqual(normalizeSettings({ max_template_date: value }).values.max_template_date, today());
  assert.strictEqual(normalizeSettings({ max_template_date: '2021-09-30' }).values.max_template_date, '2021-09-30');
  assert.strictEqual(isDay('2026-02-28'), true);
  for (const bad of ['2026-02-30', '28/02/2026', '', null]) assert.strictEqual(isDay(bad), false);
});

// Other work takes a job's place: it is in the queue again, nothing has failed,
// and what it had finished keeps its time.
test('a job put back in the queue counts as requeued, not failed', async () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'apfeat-'));
  siteConfig.init({ getModuleConfig: () => ({ LIBRARY_DIR: library, GENETIC_DB_DIR: '/db' }) });
  const runDir = path.join('precompute-runs', 'run-1-batch-5');
  const dir = path.join(library, runDir);
  fs.mkdirSync(dir, { recursive: true });
  const line = (i, status, seconds = 0) => `${i}\t300\t${seconds}\t0\t${status}\t1\t0\tn1\t77\n`;
  fs.writeFileSync(path.join(dir, 'timings.tsv'), line(1, 'running') + line(1, 'ok', 50) + line(2, 'running'));
  fs.writeFileSync(path.join(dir, 'restarts'), '0\n');
  const row = { id: 5, run_id: 1, user_id: 1, state: 'RUNNING', slurm_job_id: '77', run_dir: runDir, names_json: '["P1","P2"]', message: '', ingested: 0, requeues: 0, preempted_since: 0, mode: 'features' };
  const results = new Map();
  const cancelled = [];
  let runStatus = 'running';
  let answer = { state: 'PREEMPTED' };
  const conn = {
    batch: async () => {}, // the speed samples
    query: async (sql, values) => {
      if (sql.startsWith('SELECT status FROM alphapulldown_feature_runs')) return [{ status: runStatus }];
      if (sql.startsWith('SELECT * FROM alphapulldown_feature_jobs')) return [{ ...row }];
      if (sql.startsWith('SELECT name, status')) return [...results].map(([name, status]) => ({ name, status }));
      if (sql.includes('INSERT INTO alphapulldown_feature_results')) results.set(values[2], values[4]);
      if (sql.startsWith('UPDATE alphapulldown_feature_jobs SET state')) [row.state, row.message, row.ingested, row.requeues, row.preempted_since] = values;
      return [];
    }
  };
  const coreApi = {
    featureRefreshMs: 0,
    callModuleAsUser: async (user, moduleId, method, route) => {
      if (method === 'POST') cancelled.push(route);
      return { ok: true, data: answer };
    }
  };
  const runs = createFeatureRuns(coreApi, fn => fn(conn));
  const counted = () => runPlan.counts(['P1', 'P2'], new Set(['P1']), [...results].map(([name, status]) => ({ name, status, job_id: 5 })), new Set([5])).counts;
  try {
    // Slurm may call it preempted before the new start is recorded
    await runs.refresh(1, { now: true });
    assert.deepStrictEqual([row.state, row.ingested, row.requeues], ['REQUEUED', 0, 1]);
    assert.deepStrictEqual([...results], [['P1', 'ok'], ['P2', 'requeued']]);
    assert.deepStrictEqual(counted(), { total: 2, done: 1, running: 0, failed: 0, left: 1 });
    assert.deepStrictEqual(runPlan.jobCounts([row]), { total: 1, waiting: 0, running: 0, queued: 1, unassigned: 0, byHand: 0, preempted: 0, lastPreemptedAt: null, lostSeconds: 0, requeued: 1, perJob: 2 });

    // started again: the finished protein is skipped, its search still counts
    answer = { state: 'RUNNING', restarts: 1 };
    fs.writeFileSync(path.join(dir, 'restarts'), '1\n');
    fs.appendFileSync(path.join(dir, 'timings.tsv'), line(1, 'skipped') + line(2, 'running'));
    await runs.refresh(1, { now: true });
    assert.deepStrictEqual([row.state, row.requeues, row.preempted_since], ['RUNNING', 1, 0]);
    assert.deepStrictEqual([...results], [['P1', 'ok'], ['P2', 'running']]);

    // a job an earlier version took for ended is asked about again
    Object.assign(row, { state: 'PREEMPTED', ingested: 1 });
    answer = { state: 'PENDING', restarts: 2 };
    runStatus = 'stopped';
    await runs.refresh(1, { now: true });
    assert.deepStrictEqual([row.state, row.ingested, row.requeues], ['PENDING', 0, 2]);
    assert.deepStrictEqual(cancelled, ['/external/jobs/77/cancel']);

    // preempted for good: after a while it has ended
    Object.assign(row, { preempted_since: 1000 });
    answer = { state: 'PREEMPTED' };
    await runs.refresh(1, { now: true });
    assert.deepStrictEqual([row.state, row.ingested], ['PREEMPTED', 1]);
    assert.strictEqual(results.get('P2'), 'interrupted');
  } finally {
    siteConfig.init({ getModuleConfig: () => ({}) });
    fs.rmSync(library, { recursive: true, force: true });
  }
});
