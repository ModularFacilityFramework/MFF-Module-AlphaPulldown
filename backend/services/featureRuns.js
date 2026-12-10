// The disk, database and Slurm side of precomputing a proteome's features. It
// is a service of the facility: the job folders are in the shared library's
// precompute-runs/, which only the backend writes, apart from the shared
// features they publish into, and the jobs run as the facility's service
// account (the Slurm module's "precompute" kind), whoever pressed the button.
// Who that was is in the run's events.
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
const store = require('./libraryStore');
const siteConfig = require('./siteConfig');
const { recordSamples } = require('./speedRecorder');
const manifest = require('../../module.manifest.json');
const { httpError } = require('./httpError');

// The Slurm module takes a job of this kind only from precompute-runs/<one folder>.
const JOB_KIND = 'precompute';
const runsPrefix = `${store.RUNS_DIRNAME}${path.sep}`;
// Where earlier versions put a job's folder: in the library, or in the
// workspace of whoever sent it. Their jobs are still followed there.
const EARLIER_IN_LIBRARY = `features${path.sep}`;
const EARLIER_IN_WORKSPACE = `module-AlphaPulldown${path.sep}`;
const MAX_TIMINGS_BYTES = 8 * 1024 * 1024;
const ERROR_TAIL = 500;
// A preempted job (or one on a node that failed) is put back in the queue, but
// Slurm may call it preempted for a while first. Only after this long is it
// taken to have ended.
const PREEMPTED_GRACE_SECONDS = 30 * 60;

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
  // Only what belongs to what the run is doing now: its features, or redoing
  // their templates.
  const resultsOf = runId => db(conn => conn.query(
    `SELECT r.* FROM alphapulldown_feature_results r
       JOIN alphapulldown_feature_jobs j ON j.id = r.job_id
       JOIN alphapulldown_feature_runs x ON x.id = r.run_id
      WHERE r.run_id = ? AND j.mode = x.mode ORDER BY r.id`,
    [runId]
  ));

  const setState = (jobId, state, message = '', slurmId = undefined) => db(conn => (slurmId === undefined
    ? conn.query('UPDATE alphapulldown_feature_jobs SET state = ?, message = ? WHERE id = ?', [state, String(message).slice(0, 600), jobId])
    : conn.query('UPDATE alphapulldown_feature_jobs SET state = ?, message = ?, slurm_job_id = ? WHERE id = ?', [state, String(message).slice(0, 600), slurmId, jobId])));

  // What a job's run_dir is relative to; null when that cannot be reached.
  async function rootOf(job, libraryDir) {
    const dir = String(job.run_dir || '');
    if (dir.startsWith(runsPrefix) || dir.startsWith(EARLIER_IN_LIBRARY)) return libraryDir || null;
    if (!dir.startsWith(EARLIER_IN_WORKSPACE)) return null;
    const workspace = await coreApi.getUserWorkspacePathForUserId(job.user_id);
    return workspace && workspace.active ? workspace.path : null;
  }

  // Writes one folder per batch into precompute-runs/ and a WAITING row for
  // each. Nothing is sent yet. Returns the new job rows' ids.
  async function prepareJobs({ run, proteins, libraryDir, setDir, settings, user, method, hardware, templatesSince = null }) {
    const ids = [];
    const runsDir = path.join(libraryDir, store.RUNS_DIRNAME);
    for (const made of [libraryDir, runsDir]) await store.keepToBackend(libraryDir, made);
    for (const batch of runPlan.batches(proteins)) {
      const resources = runPlan.batchResources(settings, batch.length);
      const insert = await db(conn => conn.query(
        'INSERT INTO alphapulldown_feature_jobs (run_id, user_id, names_json, cpus, method, hardware, mode) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [run.id, user.id, JSON.stringify(batch.map(p => p.name)), resources.cpus, method, hardware, templatesSince ? 'templates' : 'features']
      ));
      const jobId = Number(insert.insertId);
      ids.push(jobId);
      const dir = path.join(runsDir, `run-${run.id}-batch-${jobId}`);
      const written = plan.buildRunFiles({
        slug: `ap-features-${run.id}`,
        settings: { ...settings, ...siteConfig.mambaSettings() },
        email: '', // hundreds of jobs: no mail
        resources,
        proteins: batch.map(p => ({ ...p, outDir: setDir })),
        featuresDir: '',
        redo: false,
        service: true,
        templatesSince
      });
      written['provenance.json'] = `${JSON.stringify({ schema: 1, kind: 'proteome-features', module: { id: manifest.id, version: manifest.version }, featureSet: path.basename(setDir), createdAt: new Date().toISOString() }, null, 2)}\n`;
      for (const made of [dir, path.join(dir, 'logs'), path.join(dir, 'index')]) await store.keepToBackend(libraryDir, made);
      for (const [name, content] of Object.entries(written)) {
        await files.writeFile(libraryDir, path.join(dir, name), content, { mode: name.endsWith('.sh') ? 0o755 : 0o644, exact: true });
      }
      await db(conn => conn.query('UPDATE alphapulldown_feature_jobs SET run_dir = ? WHERE id = ?', [path.relative(libraryDir, dir), jobId]));
    }
    return ids;
  }

  // Takes back jobs that were prepared and never accepted: their rows and folders.
  async function discard(ids) {
    const libraryDir = siteConfig.libraryDir();
    for (const id of ids) {
      const [job] = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_jobs WHERE id = ?', [id]));
      if (!job || job.slurm_job_id) continue;
      if (libraryDir && job.run_dir.startsWith(runsPrefix)) {
        await files.remove(libraryDir, path.join(libraryDir, job.run_dir), { recursive: true, force: true }).catch(() => {});
      }
      await db(conn => conn.query('DELETE FROM alphapulldown_feature_jobs WHERE id = ?', [id]));
    }
  }

  // Sends the run's waiting jobs, one after another. The first refusal ends it:
  // the rest would be refused too. onFirst is told what the first answer was
  // ({ refused: '' or why }) while the others are still being sent.
  async function send(runId, onFirst = () => {}) {
    if (sending.has(runId)) {
      onFirst({ refused: '' });
      return;
    }
    sending.add(runId);
    let told = false;
    const tell = refused => {
      if (told) return;
      told = true;
      onFirst({ refused });
    };
    try {
      const all = await jobsOf(runId);
      const waiting = all.filter(j => j.state === 'WAITING');
      // Only as many as the queue has room for; the rest stay WAITING and go as these start.
      let room = runPlan.queueRoom(all);
      let refused = '';
      for (const job of waiting) {
        const [run] = await db(conn => conn.query('SELECT status FROM alphapulldown_feature_runs WHERE id = ?', [runId]));
        if (!run || run.status === 'stopped' || refused) {
          await setState(job.id, 'NOT_SENT', refused);
          continue;
        }
        if (room <= 0) break;
        let workDir;
        try {
          workDir = await fs.realpath(path.join(siteConfig.libraryDir(), job.run_dir));
        } catch (err) {
          refused = 'The job folder in the shared library could not be read.';
          await setState(job.id, 'REFUSED', refused);
          tell(refused);
          continue;
        }
        const answer = await coreApi.callModuleAsUser(job.user_id, 'slurm', 'POST', '/external/jobs', {
          body: { workDir, jobName: `ap-features-${runId}`, kind: JOB_KIND },
          timeoutMs: 60000
        });
        if (answer.ok) {
          await setState(job.id, 'PENDING', '', String(answer.data.jobId));
          room -= 1;
          tell('');
        } else {
          const data = answer.data && typeof answer.data === 'object' ? answer.data : {};
          const text = slurm.refusalText({ message: typeof data.message === 'string' ? data.message : '', status: answer.status, error: answer.error });
          // it may be queued all the same: then the run is real and is kept
          const maybe = slurm.mayBeQueued(answer);
          await setState(job.id, maybe ? 'UNKNOWN' : 'REFUSED', text);
          refused = text;
          await addEvent(runId, job.user_id, 'not sent', text);
          tell(maybe ? '' : text);
        }
      }
      tell('');
    } finally {
      sending.delete(runId);
      tell('The jobs could not be sent.');
    }
  }

  // send(), resolving as soon as the first job has had its answer.
  function launch(runId) {
    return new Promise((resolve, reject) => {
      send(runId, resolve).catch(err => {
        console.error(`[alphapulldown] sending the jobs of feature run ${runId} failed:`, err);
        reject(err);
      });
    });
  }

  // Reads what a job wrote about its proteins into the database.
  // waiting: the job is in the queue, so a protein it had started was cut off.
  // Returns whether it had started any.
  async function readJob(job, root, ended, waiting) {
    const dir = path.join(root, job.run_dir);
    let text = '';
    try {
      text = await files.readFile(root, path.join(dir, 'timings.tsv'), 'utf8', { maxBytes: MAX_TIMINGS_BYTES });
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
      let { status } = t;
      if (status === 'running') status = ended ? 'interrupted' : waiting ? 'requeued' : status;
      // a running one may have started again since the last look
      if (before.get(name) === status && status !== 'running') continue;
      const failed = status === 'failed' || status === 'oom';
      const error = failed ? (t.exit === 124 ? 'It ran longer than the time limit for one protein.' : await tail(root, path.join(dir, 'logs', `${t.index}.log`))) : '';
      const when = t.when || {};
      await db(conn => conn.query(
        `INSERT INTO alphapulldown_feature_results (run_id, job_id, name, length, status, seconds, exit_code, node, started_at, ended_at, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE status = VALUES(status), seconds = VALUES(seconds), exit_code = VALUES(exit_code), node = VALUES(node), started_at = VALUES(started_at), ended_at = VALUES(ended_at), error = VALUES(error)`,
        [job.run_id, job.id, name, t.length, status, t.seconds, t.exit, when.node || '', at(when.start), at(when.end), error.slice(-600)]
      ));
      // redoing templates says nothing about how long a search takes
      if (job.mode !== 'templates' && ['ok', 'oom', 'failed'].includes(status)) samples.push({ stage: 'msa', lenA: t.length, method: job.method, hardware: job.hardware, outcome: status, runSeconds: t.seconds });
    }
    if (samples.length > 0) await db(conn => recordSamples(conn, samples));
    return rows.length > 0;
  }

  // How often the job says Slurm has started it again; null before it has said.
  async function restartsOf(job, root) {
    try {
      const text = await files.readFile(root, path.join(root, job.run_dir, 'restarts'), 'utf8', { maxBytes: 32 });
      return /^\d{1,5}\n?$/.test(text) ? Number(text) : null;
    } catch (err) {
      if (err.code !== 'ENOENT' && !err.outsideWorkspace) throw err;
      return null;
    }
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
    const libraryDir = siteConfig.libraryDir();
    const [run] = await db(conn => conn.query('SELECT status FROM alphapulldown_feature_runs WHERE id = ?', [runId]));
    // an earlier version took 'preempted' for the end: those are asked about again
    const takenForEnded = j => j.state === 'PREEMPTED' && !Number(j.preempted_since);
    for (const job of (await jobsOf(runId)).filter(j => !j.ingested || takenForEnded(j))) {
      if (job.state === 'WAITING') continue;
      const root = await rootOf(job, libraryDir);
      let { state } = job;
      let restartedBySlurm = 0;
      if (job.slurm_job_id && (!plan.isTerminalState(state) || takenForEnded(job))) {
        const answer = await coreApi.callModuleAsUser(job.user_id, 'slurm', 'GET', `/external/jobs/${job.slurm_job_id}`);
        if (answer.ok) {
          state = String(answer.data.state || state).slice(0, 30);
          restartedBySlurm = Number(answer.data.restarts) || 0;
        } else statusError = `The Slurm module could not say how the jobs are doing: ${answer.error}`;
      }
      let preemptedSince = 0;
      if (job.slurm_job_id && /^(PREEMPTED|REQUEUED|NODE_FAIL)/.test(state)) {
        const now = Math.floor(Date.now() / 1000);
        preemptedSince = Number(job.preempted_since) || now;
        if (now - preemptedSince < PREEMPTED_GRACE_SECONDS) state = 'REQUEUED';
      }
      const ended = state !== 'UNKNOWN' && (plan.isTerminalState(state) || !job.slurm_job_id);
      const waiting = !ended && runPlan.WAITING_AGAIN.includes(state);
      let started = false;
      let restarts = null;
      if (root && state !== 'NOT_SENT') {
        started = await readJob(job, root, ended, waiting);
        restarts = await restartsOf(job, root);
      }
      // in the queue after having started means it was put back there
      const requeues = Math.max(
        Number(job.requeues) || 0,
        restartedBySlurm,
        (restarts || 0) + (waiting && (started || restarts !== null) ? 1 : 0),
        state === 'REQUEUED' ? 1 : 0
      );
      // a job put back in the queue as the run was stopped is cancelled again
      if (run && run.status === 'stopped' && waiting && requeues > 0) {
        await coreApi.callModuleAsUser(job.user_id, 'slurm', 'POST', `/external/jobs/${job.slurm_job_id}/cancel`);
      }
      let { message } = job;
      if (state !== job.state && state !== 'COMPLETED' && ended && root) {
        message = (await tail(root, path.join(root, job.run_dir, 'slurm.err'))) || message;
      }
      await db(conn => conn.query(
        'UPDATE alphapulldown_feature_jobs SET state = ?, message = ?, ingested = ?, requeues = ?, preempted_since = ? WHERE id = ?',
        [state, message.slice(-600), ended ? 1 : 0, requeues, preemptedSince, job.id]
      ));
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

  // Sends what the queue has room for of every run's waiting jobs: called every
  // minute, so a run's jobs follow as its earlier ones start.
  async function topUp() {
    const rows = await db(conn => conn.query("SELECT DISTINCT j.run_id FROM alphapulldown_feature_jobs j JOIN alphapulldown_feature_runs r ON r.id = j.run_id WHERE j.state = 'WAITING' AND r.status <> 'stopped'"));
    for (const { run_id: runId } of rows) {
      if (sending.has(Number(runId))) continue;
      await refresh(Number(runId));
      await send(Number(runId));
    }
  }

  return { topUp, exclusive, dropWaiting, addEvent, jobsOf, resultsOf, prepareJobs, discard, send, launch, refresh, cancel, sizeOf, isSending: id => sending.has(id), provenance };
};
