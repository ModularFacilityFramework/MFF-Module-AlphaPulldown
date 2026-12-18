// One protein failing never fails its batch: the batch searches the rest, the
// failure says why (exit, memory, the search program's own end), and the
// protein is tried once more in a job of its own.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const plan = require('./msaPlan');
const retry = require('./featureRetry');
const runPlan = require('./featureRunPlan');
const createFeatureRuns = require('./featureRuns');
const siteConfig = require('./siteConfig');

const SETTINGS = { env_manager: 'micromamba', env_name: 'e', data_dir: '/data/db', max_template_date: '2050-01-01', msa_cpus_per_task: 1, msa_mem: '64G', msa_time: '1:00:00', msa_array_throttle: 1 };
const GB = 1024;

// A batch of three proteins as the service writes it, with a stand-in search:
// protein P2 is made to fail as `how` says, the others succeed.
function runBatch(t, how) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-retry-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const [bin, set, run] = ['bin', 'set', 'run'].map(n => path.join(base, n));
  [bin, run, path.join(run, 'logs'), path.join(run, 'index'), path.join(set, 'index'), path.join(set, '.locks')].forEach(d => fs.mkdirSync(d, { recursive: true }));
  const fail = {
    // jackhmmer killed (memory), AlphaFold 3 then only says that it failed
    killed: ['  jackhmmer "$db/mgy.fa"', '  echo "Jackhmmer (mgy.fa) failed." >&2; exit 1'],
    error: ['  echo "RuntimeError: something in the sequence" >&2; exit 1'],
    // the script of the protein itself is killed, not only the search
    script: ['  kill -9 "$(ps -o ppid= -p "$PPID" | tr -d " ")" "$PPID" 2> /dev/null; kill -9 $$']
  }[how];
  fs.writeFileSync(path.join(bin, 'jackhmmer'), '#!/bin/bash\nkill -9 $$\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'create_individual_features.py'), [
    '#!/bin/bash',
    'db=/data/db',
    // eslint-disable-next-line no-template-curly-in-string
    'for a in "$@"; do case "$a" in --output_dir=*) out="${a#--output_dir=}";; --seq_index=*) i="${a#--seq_index=}";; esac; done',
    'if [ "$i" = 2 ]; then', ...fail, 'fi',
    // eslint-disable-next-line no-template-curly-in-string
    'echo features > "$out/P${i}_af3_input.json.xz"',
    ''
  ].join('\n'), { mode: 0o755 });
  const proteins = [1, 2, 3].map(i => ({ name: `P${i}`, length: 3, sequence: 'MKT', outDir: set }));
  const written = plan.buildRunFiles({ slug: 'x', settings: SETTINGS, email: '', resources: runPlan.batchResources(SETTINGS, 3, 3), proteins, featuresDir: '', redo: false, service: true });
  Object.entries(written).forEach(([name, content]) => fs.writeFileSync(path.join(run, name), content));
  const lines = written['submit.sh'].split('\n');
  fs.writeFileSync(path.join(run, 'search.sh'), ['set -uo pipefail', ...lines.slice(lines.findIndex(l => l.startsWith('seq 1 3 | xargs')))].join('\n'));
  const result = spawnSync('bash', ['search.sh'], { cwd: run, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SLURM_MEM_PER_NODE: '65536' } });
  const timings = plan.parseTimings(fs.readFileSync(path.join(run, 'timings.tsv'), 'utf8'));
  const log = fs.readFileSync(path.join(run, 'logs', '2.log'), 'utf8');
  return { result, timings, log, set };
}

const skip = { skip: process.platform === 'win32' };

test('a protein whose search is killed is dropped as out of memory and the batch completes', skip, t => {
  const { result, timings, log, set } = runBatch(t, 'killed');
  assert.strictEqual(result.status, 0, String(result.stderr));
  assert.deepStrictEqual(timings.map(r => [r.index, r.status]), [[1, 'ok'], [2, 'oom'], [3, 'ok']]);
  assert.ok(fs.existsSync(path.join(set, 'P1_af3_input.json.xz')) && fs.existsSync(path.join(set, 'P3_af3_input.json.xz')));
  assert.ok(!fs.existsSync(path.join(set, 'P2_af3_input.json.xz')));
  const why = retry.reason({ status: 'oom', exit: 137, log });
  assert.match(why, /^Out of memory: .*at the 65536 MB this job asked for/);
  assert.match(why, /jackhmmer exit 137 on mgy\.fa/);
});

test('any other failure is recorded with its exit and its own words, and the batch completes', skip, t => {
  const { result, timings, log } = runBatch(t, 'error');
  assert.strictEqual(result.status, 0, String(result.stderr));
  assert.deepStrictEqual(timings.map(r => r.status), ['ok', 'failed', 'ok']);
  const why = retry.reason({ status: 'failed', exit: 1, log });
  assert.match(why, /^Failed: exit 1, 65536 MB asked for.*RuntimeError: something in the sequence$/);
  assert.strictEqual(retry.outOfMemory('failed', log), false);
});

test('a protein script killed by a signal does not stop the batch either', skip, t => {
  const { result, timings } = runBatch(t, 'script');
  assert.strictEqual(result.status, 0, String(result.stderr));
  assert.deepStrictEqual(timings.filter(r => r.status === 'ok').map(r => r.index), [1, 3]);
});

test('a try after running out of memory asks for more, any other for the same', () => {
  assert.ok(retry.outOfMemory('failed', 'Jackhmmer (x.fa) failed. Jackhmmer (x.fa) stderr begin:\nI1207 subprocess_utils.py:110] Jackhmmer (x.fa) stderr end.'));
  assert.strictEqual(retry.memoryOf('#SBATCH --mem=65536M\n'), 64 * GB);
  const ask = (gb, outOfMemory) => retry.memoryMB({ asked: gb * GB, outOfMemory, setup: '64G' }) / GB;
  assert.deepStrictEqual([ask(64, true), ask(160, true), ask(384, true), ask(700, true), ask(64, false)], [160, 320, 600, 700, 64]);
});

test('the module tries a failed protein once, alone, with more memory', async () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-retry-db-'));
  siteConfig.init({ getModuleConfig: () => ({ LIBRARY_DIR: library, GENETIC_DB_DIR: '/db' }) });
  const runDir = path.join('precompute-runs', 'run-1-batch-5');
  const dir = path.join(library, runDir);
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'msa_input.fasta'), '>P1\nMKT\n>P2\nMKTAYIAK\n');
  fs.writeFileSync(path.join(dir, 'submit.sh'), '#SBATCH --mem=65536M\n');
  fs.writeFileSync(path.join(dir, 'logs', '2.log'), 'Out of memory: Slurm stopped the search.\n');
  fs.writeFileSync(path.join(dir, 'timings.tsv'), '1\t3\t10\t0\tok\t100\t110\tn1\t50\n2\t8\t20\t137\toom\t110\t130\tn1\t50\n');
  const jobs = [{ id: 5, run_id: 1, user_id: 1, state: 'RUNNING', slurm_job_id: '50', run_dir: runDir, names_json: '["P1","P2"]', message: '', ingested: 0, requeues: 0, preempted_since: 0, mode: 'features', method: '', hardware: '' }];
  const retries = [];
  const conn = {
    batch: async () => {},
    query: async (sql, values) => {
      if (sql.startsWith('SELECT status FROM alphapulldown_feature_runs')) return [{ status: 'running' }];
      if (sql.startsWith('SELECT set_key FROM alphapulldown_feature_runs')) return [{ set_key: 'UP000000625_2026_04_all_v1_abcdef01' }];
      if (sql.startsWith('SELECT * FROM alphapulldown_feature_jobs')) return jobs.map(j => ({ ...j }));
      if (sql.startsWith('SELECT id FROM alphapulldown_feature_retries')) return retries.filter(r => r.job_id === values[0]);
      if (sql.startsWith('INSERT IGNORE INTO alphapulldown_feature_retries')) {
        if (retries.some(r => r.from_job_id === values[1] && r.name === values[2])) return { affectedRows: 0 };
        retries.push({ run_id: values[0], from_job_id: values[1], name: values[2], job_id: 0 });
        return { affectedRows: 1 };
      }
      if (sql.startsWith('UPDATE alphapulldown_feature_retries')) Object.assign(retries[0], { job_id: values[0], memory_mb: values[1] });
      if (sql.startsWith('INSERT INTO alphapulldown_feature_jobs')) {
        const [run_id, user_id, names_json, cpus, method, hardware, mode] = values;
        jobs.push({ id: 6, run_id, user_id, names_json, cpus, method, hardware, mode, state: 'WAITING', ingested: 0 });
        return { insertId: 6 };
      }
      if (sql.startsWith('UPDATE alphapulldown_feature_jobs SET run_dir')) jobs[1].run_dir = values[0];
      return [];
    }
  };
  const runs = createFeatureRuns({ featureRefreshMs: 0, callModuleAsUser: async (user, moduleId, method, route) => (route === '/external/queue' ? { ok: true, data: { jobs: [] } } : { ok: true, data: { state: 'RUNNING' } }) }, fn => fn(conn));
  try {
    await runs.refresh(1, { now: true });
    await runs.refresh(1, { now: true });
    assert.deepStrictEqual(retries, [{ run_id: 1, from_job_id: 5, name: 'P2', job_id: 6, memory_mb: 160 * GB }]);
    assert.strictEqual(jobs.length, 2);
    const own = path.join(library, jobs[1].run_dir);
    assert.strictEqual(jobs[1].names_json, '["P2"]');
    assert.strictEqual(fs.readFileSync(path.join(own, 'msa_input.fasta'), 'utf8'), '>P2\nMKTAYIAK\n');
    const submit = fs.readFileSync(path.join(own, 'submit.sh'), 'utf8');
    assert.match(submit, /#SBATCH --mem=163840M/);
    assert.match(submit, /seq 1 1 \| xargs/);
    // until the try has an answer the protein is not counted as failed
    const results = [{ name: 'P2', job_id: 5, status: 'oom', length: 8 }];
    const before = runPlan.counts(['P2'], new Set(), results, new Set([6]), retries);
    assert.deepStrictEqual([before.counts.failed, before.retrying], [0, 1]);
    const after = runPlan.counts(['P2'], new Set(), [...results, { name: 'P2', job_id: 6, status: 'oom', length: 8 }], new Set(), retries);
    assert.deepStrictEqual([after.counts.failed, after.failed[0].triedAgain], [1, true]);
  } finally {
    siteConfig.init({ getModuleConfig: () => ({}) });
    fs.rmSync(library, { recursive: true, force: true });
  }
});
