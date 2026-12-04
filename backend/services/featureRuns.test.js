// The precompute service's job folders and sets: in the shared library, in the
// feature set's own runs/ folder, written by the backend's account only.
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

test('a job folder is in the set\'s runs/ folder, nothing in it writable by others, and is sent as a precompute job', async () => {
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
      if (sql.startsWith('SELECT * FROM alphapulldown_feature_jobs')) return rows;
      return { insertId: 7 };
    }
  };
  const coreApi = { callModuleAsUser: async (...args) => { sent.push(args); return { ok: false, status: 403, data: { message: 'No such job kind here.' } }; } };
  const runs = createFeatureRuns(coreApi, fn => fn(conn));
  try {
    await store.ensureLayout(library);
    const setDir = await store.ensureFeatureSet(library, KEY, { proteome: {}, config: {} }, { service: true });
    const settings = await load({ query: async () => [] }, '2026-12-04');
    assert.strictEqual(settings.msa_partition, 'cpu');
    const ids = await runs.prepareJobs({
      run: { id: 3, set_key: KEY }, proteins: [{ name: 'P1', sequence: 'MKT', length: 3 }], libraryDir: library, setDir, settings, user: { id: 1 }, method: 'af3', hardware: 'cpu/8cpu'
    });
    assert.deepStrictEqual(ids, [7]);
    assert.strictEqual(rows[0].run_dir, path.join('features', KEY, 'runs', 'run-3-batch-7'));
    const dir = path.join(library, rows[0].run_dir);
    const script = fs.readFileSync(path.join(dir, 'submit.sh'), 'utf8');
    assert.match(script, /#SBATCH --partition=cpu/);
    assert.match(script, /umask 022/);
    assert.ok(!script.includes('--mail-user'));
    assert.match(fs.readFileSync(path.join(dir, 'run_one.sh'), 'utf8'), /umask 022/);
    for (const { path: file, info } of everything(library)) assert.strictEqual(info.mode & 0o022, 0, `${file} is writable by others`);

    assert.deepStrictEqual(await runs.launch(3), { refused: 'No such job kind here.' });
    const [userId, moduleId, method, route, options] = sent[0];
    assert.deepStrictEqual([userId, moduleId, method, route], [1, 'slurm', 'POST', '/external/jobs']);
    assert.deepStrictEqual(options.body, { workDir: fs.realpathSync(dir), jobName: 'ap-features-3', kind: 'precompute' });
    assert.strictEqual(rows[0].state, 'REFUSED');
  } finally {
    process.umask(before);
    siteConfig.init({});
    fs.rmSync(library, { recursive: true, force: true });
  }
});

test('the service has its own sets, and users\' sets stay open to their jobs', () => {
  const build = { upid: 'UP000000625', release: '2026_04', subset: 'all', tag: 'v1', format: 'af3_json', maxTemplateDate: '2026-12-04', dataDir: '/db' };
  assert.notStrictEqual(paths.featureSetKey({ ...build, service: true }), paths.featureSetKey(build));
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
