// The disk, database and Slurm side of precomputing a proteome's features.
// Nothing here waits in the background for jobs: where a run stands is worked
// out from Slurm, the job folders and the feature files whenever somebody
// looks. Only the sending of a run's jobs goes on after the request; what a
// stopped backend had not sent yet is sent again by Resume.
const path = require('path');
const fs = require('fs').promises;
const plan = require('./msaPlan');
const runPlan = require('./featureRunPlan');
const files = require('./workspaceFiles');
const slurm = require('./slurmClient');
const provenance = require('./provenance');
const paths = require('./libraryPaths');
const { MODULE_DIRNAME } = require('./projectPaths');
const { recordSamples } = require('./speedRecorder');
const manifest = require('../../module.manifest.json');
const { httpError } = require('./httpError');

// Under the module's own folder: the Slurm module takes a job from nowhere else.
const FOLDER = path.join(MODULE_DIRNAME, 'features-runs');
const MAX_TIMINGS_BYTES = 8 * 1024 * 1024;
const ERROR_TAIL = 500;

// The end of a file a job wrote, '' when it is not there or must not be read.
async function tail(root, file, length = ERROR_TAIL) {
  let handle;
  try {
    handle = await files.openForRead(root, file);
    const { size } = await handle.stat();
    const take = Math.min(size, length);
    const buffer = Buffer.alloc(take);
    await handle.read(buffer, 0, take, size - take);
    return buffer.toString('utf8').replace(/[^\x20-\x7e\n\t]/g, ' ').trim();
  } catch (err) {
    return '';
  } finally {
    if (handle) await handle.close();
  }
}

module.exports = function createFeatureRuns(coreApi, db) {
  const sending = new Set(); // run ids whose jobs are being sent now
  const busy = new Set(); // run ids or set keys an action is working on
  const looked = new Map(); // run id -> { at, promise }: Slurm is not asked more often
  const everyMs = coreApi.featureRefreshMs === undefined ? 15000 : coreApi.featureRefreshMs;

  async function workspaceOf(userId) {
    const ws = await coreApi.getUserWorkspacePathForUserId(userId);
    return ws && ws.active ? ws : null;
  }

  async function exclusive(key, fn) {
    if (busy.has(key)) throw httpError(409, 'Somebody is starting or stopping this run right now. Try again in a moment.');
    busy.add(key);
    try {
      return await fn();
    } finally {
      busy.delete(key);
    }
  }

  const addEvent = (runId, userId, action, detail = '') => db(conn => conn.query(
    'INSERT INTO alphapulldown_feature_events (run_id, user_id, action, detail) VALUES (?, ?, ?, ?)',
    [runId, userId, action, String(detail).slice(0, 600)]
  ));

  const jobsOf = runId => db(conn => conn.query('SELECT * FROM alphapulldown_feature_jobs WHERE run_id = ? ORDER BY id', [runId]));
  const resultsOf = runId => db(conn => conn.query('SELECT * FROM alphapulldown_feature_results WHERE run_id = ? ORDER BY id', [runId]));

  const setState = (jobId, state, message = '', slurmId = undefined) => db(conn => (slurmId === undefined
    ? conn.query('UPDATE alphapulldown_feature_jobs SET state = ?, message = ? WHERE id = ?', [state, String(message).slice(0, 600), jobId])
    : conn.query('UPDATE alphapulldown_feature_jobs SET state = ?, message = ?, slurm_job_id = ? WHERE id = ?', [state, String(message).slice(0, 600), slurmId, jobId])));

  // Writes one folder per batch into the user's workspace and a WAITING row
  // for each. Nothing is sent yet.
  async function prepareJobs({ run, proteins, setDir, settings, user, email, workspace, method, hardware }) {
    for (const batch of runPlan.batches(proteins)) {
      const resources = runPlan.batchResources(settings, batch.length);
      const insert = await db(conn => conn.query(
        'INSERT INTO alphapulldown_feature_jobs (run_id, user_id, names_json, cpus, method, hardware) VALUES (?, ?, ?, ?, ?, ?)',
        [run.id, user.id, JSON.stringify(batch.map(p => p.name)), resources.cpus, method, hardware]
      ));
      const jobId = Number(insert.insertId);
      const runDir = path.join(FOLDER, `run-${run.id}`, `batch-${jobId}`);
      const dir = path.join(workspace.path, runDir);
      const written = plan.buildRunFiles({
        slug: `ap-features-${run.id}`,
        settings,
        email: '', // hundreds of jobs: no mail
        resources,
        proteins: batch.map(p => ({ ...p, outDir: setDir })),
        featuresDir: '',
        redo: false
      });
      written['provenance.json'] = `${JSON.stringify({ schema: 1, kind: 'proteome-features', module: { id: manifest.id, version: manifest.version }, featureSet: path.basename(setDir), createdAt: new Date().toISOString() }, null, 2)}\n`;
      await files.mkdir(workspace.path, path.join(dir, 'logs'));
      await files.mkdir(workspace.path, path.join(dir, 'index'));
      for (const [name, content] of Object.entries(written)) {
        await files.writeFile(workspace.path, path.join(dir, name), content, { mode: name.endsWith('.sh') ? 0o755 : 0o644 });
      }
      await db(conn => conn.query('UPDATE alphapulldown_feature_jobs SET run_dir = ? WHERE id = ?', [runDir, jobId]));
    }
  }

  // Sends the run's waiting jobs, one after another, as the user who asked.
  // The first refusal ends it: the rest would be refused too.
  async function send(runId) {
    if (sending.has(runId)) return;
    sending.add(runId);
    try {
      const waiting = (await jobsOf(runId)).filter(j => j.state === 'WAITING');
      let refused = '';
      for (const job of waiting) {
        const [run] = await db(conn => conn.query('SELECT status FROM alphapulldown_feature_runs WHERE id = ?', [runId]));
        if (!run || run.status === 'stopped' || refused) {
          await setState(job.id, 'NOT_SENT', refused);
          continue;
        }
        const workspace = await workspaceOf(job.user_id);
        if (!workspace) {
          refused = 'Workspace storage is not available for this account.';
          await setState(job.id, 'REFUSED', refused);
          continue;
        }
        const answer = await coreApi.callModuleAsUser(job.user_id, 'slurm', 'POST', '/external/jobs', {
          body: { workDir: path.join(workspace.path, job.run_dir), jobName: `ap-features-${runId}` },
          timeoutMs: 60000
        });
        if (answer.ok) {
          await setState(job.id, 'PENDING', '', String(answer.data.jobId));
        } else {
          const data = answer.data && typeof answer.data === 'object' ? answer.data : {};
          const text = slurm.refusalText({ message: typeof data.message === 'string' ? data.message : '', status: answer.status, error: answer.error });
          if (slurm.mayBeQueued(answer)) {
            await setState(job.id, 'UNKNOWN', text);
          } else {
            await setState(job.id, 'REFUSED', text);
          }
          refused = text;
          await addEvent(runId, job.user_id, 'not sent', text);
        }
      }
    } finally {
      sending.delete(runId);
    }
  }

  // Reads what a job wrote about its proteins into the database.
  async function readJob(job, workspace, ended) {
    const dir = path.join(workspace.path, job.run_dir);
    let text = '';
    try {
      text = await files.readFile(workspace.path, path.join(dir, 'timings.tsv'), 'utf8', { maxBytes: MAX_TIMINGS_BYTES });
    } catch (err) {
      if (err.code !== 'ENOENT' && !err.outsideWorkspace) throw err;
    }
    const names = JSON.parse(job.names_json);
    const rows = plan.parseTimings(text, { keepRunning: true }).filter(t => t.index <= names.length);
    const known = await db(conn => conn.query('SELECT name, status FROM alphapulldown_feature_results WHERE job_id = ?', [job.id]));
    const before = new Map(known.map(r => [r.name, r.status]));
    const at = seconds => (seconds ? new Date(seconds * 1000) : null);
    const samples = [];
    for (const t of rows) {
      const name = names[t.index - 1];
      const status = t.status === 'running' && ended ? 'interrupted' : t.status;
      if (before.get(name) === status) continue;
      const failed = status === 'failed' || status === 'oom';
      const error = failed ? (t.exit === 124 ? 'It ran longer than the time limit for one protein.' : await tail(workspace.path, path.join(dir, 'logs', `${t.index}.log`))) : '';
      const when = t.when || {};
      await db(conn => conn.query(
        `INSERT INTO alphapulldown_feature_results (run_id, job_id, name, length, status, seconds, exit_code, node, started_at, ended_at, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE status = VALUES(status), seconds = VALUES(seconds), exit_code = VALUES(exit_code), ended_at = VALUES(ended_at), error = VALUES(error)`,
        [job.run_id, job.id, name, t.length, status, t.seconds, t.exit, when.node || '', at(when.start), at(when.end), error.slice(-600)]
      ));
      if (['ok', 'oom', 'failed'].includes(status)) samples.push({ stage: 'msa', lenA: t.length, method: job.method, hardware: job.hardware, outcome: status, runSeconds: t.seconds });
    }
    if (samples.length > 0) await db(conn => recordSamples(conn, samples));
  }

  // Brings a run's jobs up to date. Returns { jobs, statusError }. One look
  // at a time per run; `now` asks again however recent the last one was.
  async function refresh(runId, { now = false } = {}) {
    const key = Number(runId);
    let last = looked.get(key);
    if (!last || (!last.pending && (now || Date.now() - last.at >= everyMs))) {
      last = { at: Date.now(), pending: true };
      last.promise = look(key).finally(() => { last.pending = false; last.at = Date.now(); });
      looked.set(key, last);
    }
    const { statusError } = await last.promise;
    return { jobs: await jobsOf(key), statusError };
  }

  async function look(runId) {
    let statusError = null;
    for (const job of (await jobsOf(runId)).filter(j => !j.ingested)) {
      if (job.state === 'WAITING') continue;
      const workspace = await workspaceOf(job.user_id);
      let { state } = job;
      if (job.slurm_job_id && !plan.isTerminalState(state)) {
        const answer = await coreApi.callModuleAsUser(job.user_id, 'slurm', 'GET', `/external/jobs/${job.slurm_job_id}`);
        if (answer.ok) state = String(answer.data.state || state).slice(0, 30);
        else statusError = `The Slurm module could not say how the jobs are doing: ${answer.error}`;
      }
      const ended = state !== 'UNKNOWN' && (plan.isTerminalState(state) || !job.slurm_job_id);
      if (workspace && job.run_dir && state !== 'NOT_SENT') await readJob(job, workspace, ended);
      let { message } = job;
      if (state !== job.state && state !== 'COMPLETED' && ended && workspace) {
        message = (await tail(workspace.path, path.join(workspace.path, job.run_dir, 'slurm.err'))) || message;
      }
      await db(conn => conn.query('UPDATE alphapulldown_feature_jobs SET state = ?, message = ?, ingested = ? WHERE id = ?', [state, message.slice(-600), ended ? 1 : 0, job.id]));
    }
    return { statusError };
  }

  // Jobs prepared earlier and never sent are not sent by a later start.
  const dropWaiting = runId => db(conn => conn.query("UPDATE alphapulldown_feature_jobs SET state = 'NOT_SENT' WHERE run_id = ? AND state = 'WAITING'", [runId]));

  async function cancel(runId) {
    const failures = [];
    for (const job of await jobsOf(runId)) {
      if (job.state === 'WAITING' && !sending.has(runId)) await setState(job.id, 'NOT_SENT');
      if (!job.slurm_job_id || plan.isTerminalState(job.state)) continue;
      const answer = await coreApi.callModuleAsUser(job.user_id, 'slurm', 'POST', `/external/jobs/${job.slurm_job_id}/cancel`);
      if (!answer.ok && answer.status !== 409) failures.push(`job ${job.slurm_job_id}: ${answer.error}`);
    }
    return failures;
  }

  // Size on disk of the named proteins' files in a set.
  async function sizeOf(libraryDir, key, names) {
    const dir = paths.featureSetDir(libraryDir, key);
    let bytes = 0;
    let found = 0;
    for (const name of names) {
      const info = await fs.lstat(path.join(dir, `${name}_af3_input.json.xz`)).catch(() => null);
      if (info && info.isFile()) {
        bytes += info.size;
        found += 1;
      }
    }
    return { bytes, found };
  }

  return { exclusive, dropWaiting, addEvent, jobsOf, resultsOf, prepareJobs, send, refresh, cancel, sizeOf, workspaceOf, isSending: id => sending.has(id), provenance };
};
