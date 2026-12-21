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
const msaStore = require('./msaStore');
const reuse = require('./featureReuse');
const store = require('./libraryStore');
const siteConfig = require('./siteConfig');
const claimWatch = require('./claimWatch');
const serviceSettings = require('./serviceSettings');
const { parseFasta } = require('./fastaTools');
const retryRule = require('./featureRetry');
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
// how much of a protein's log is looked through for why it failed
const LOG_TAIL = 20000;
// A preempted job (or one on a node that failed) is put back in the queue, but
// Slurm may call it preempted for a while first. Only after this long is it
// taken to have ended.
// (Used only when the cluster's queue cannot be read: with it, a job that is not
// in the queue and that Slurm calls preempted has ended.)
const PREEMPTED_GRACE_SECONDS = 30 * 60;
// A batch that ended without finishing its work.
const NOT_FINISHED = ['PREEMPTED', 'CANCELLED', 'NODE_FAIL', 'TIMEOUT', 'FAILED', 'OUT_OF_MEMORY', 'BOOT_FAIL', 'DEADLINE', 'REVOKED'];
// an attempt whose end was not found out: it is not asked about again
const NOT_ASKED_AGAIN = ['UNKNOWN'];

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
  // Each protein is a job of its own (nothing is lost but the one protein a stop
  // cuts off). The first jobs get their folder now; the others have theirs made
  // when they are about to be sent (see materialise), so starting a proteome of
  // thousands of proteins does not write a hundred thousand files in one request.
  const FOLDERS_NOW = 50;
  // jobs left waiting because another job searches their protein: looked at this many in one go
  const MAX_DEFERRED = 200;
  const INPUT_CHUNK = 100;

  // Writes a job's folder from what it was prepared with.
  async function writeJobFiles(libraryDir, dir, spec) {
    const written = plan.buildRunFiles({
      slug: spec.slug,
      settings: spec.settings,
      email: '', // thousands of jobs: no mail
      resources: spec.resources,
      proteins: spec.proteins.map(p => ({ ...p, outDir: spec.setDir })),
      featuresDir: '',
      redo: false,
      service: true,
      templatesSince: spec.templatesSince,
      origin: spec.origin || null
    });
    written['provenance.json'] = `${JSON.stringify({ schema: 1, kind: 'proteome-features', msaMethod: (spec.origin && spec.origin.method) || 'jackhmmer', module: { id: manifest.id, version: manifest.version }, featureSet: path.basename(spec.setDir), createdAt: spec.createdAt }, null, 2)}\n`;
    for (const made of [dir, path.join(dir, 'logs'), path.join(dir, 'index')]) await store.keepToBackend(libraryDir, made);
    for (const [name, content] of Object.entries(written)) {
      await files.writeFile(libraryDir, path.join(dir, name), content, { mode: name.endsWith('.sh') ? 0o755 : 0o644, exact: true });
    }
  }

  async function prepareJobs({ run, proteins, libraryDir, setDir, settings, user, method, hardware, templatesSince = null, msaMethod = 'jackhmmer' }) {
    const ids = [];
    const runsDir = path.join(libraryDir, store.RUNS_DIRNAME);
    for (const made of [libraryDir, runsDir]) await store.keepToBackend(libraryDir, made);
    const createdAt = new Date().toISOString();
    const later = [];
    for (const batch of runPlan.batches(proteins, { each: !templatesSince })) {
      const resources = runPlan.batchResources(settings, batch.length, templatesSince ? 0 : Math.max(...batch.map(p => Number(p.length) || 0)));
      const insert = await db(conn => conn.query(
        'INSERT INTO alphapulldown_feature_jobs (run_id, user_id, names_json, cpus, method, hardware, mode) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [run.id, user.id, JSON.stringify(batch.map(p => p.name)), resources.cpus, method, hardware, templatesSince ? 'templates' : 'features']
      ));
      const jobId = Number(insert.insertId);
      ids.push(jobId);
      const dir = path.join(runsDir, `run-${run.id}-batch-${jobId}`);
      const spec = {
        slug: `ap-features-${run.id}`,
        settings: { ...settings, ...siteConfig.mambaSettings() },
        resources,
        proteins: batch.map(p => ({ name: p.name, length: p.length, sequence: p.sequence })),
        setDir,
        templatesSince,
        createdAt,
        origin: { method: msaMethod, kind: 'precompute', runId: Number(run.id), userId: Number(user.id) }
      };
      await db(conn => conn.query('UPDATE alphapulldown_feature_jobs SET run_dir = ? WHERE id = ?', [path.relative(libraryDir, dir), jobId]));
      if (ids.length <= FOLDERS_NOW) await writeJobFiles(libraryDir, dir, spec);
      else later.push([jobId, JSON.stringify(spec)]);
    }
    for (let at = 0; at < later.length; at += INPUT_CHUNK) {
      const chunk = later.slice(at, at + INPUT_CHUNK);
      await db(conn => conn.query(`INSERT INTO alphapulldown_feature_job_inputs (job_id, input_json) VALUES ${chunk.map(() => '(?, ?)').join(', ')}`, chunk.flat()));
    }
    return ids;
  }

  // Makes the folder of a job that was prepared without one. False when it cannot be made.
  async function materialise(job) {
    const [input] = await db(conn => conn.query('SELECT input_json FROM alphapulldown_feature_job_inputs WHERE job_id = ?', [job.id]));
    if (!input) return true;
    const libraryDir = siteConfig.libraryDir();
    await writeJobFiles(libraryDir, path.join(libraryDir, job.run_dir), JSON.parse(input.input_json));
    await db(conn => conn.query('DELETE FROM alphapulldown_feature_job_inputs WHERE job_id = ?', [job.id]));
    return true;
  }

  // Forgets what jobs that will not be sent were to be made from.
  const dropInputs = runId => db(conn => conn.query(
    "DELETE FROM alphapulldown_feature_job_inputs WHERE job_id IN (SELECT id FROM alphapulldown_feature_jobs WHERE run_id = ? AND state IN ('NOT_SENT', 'REFUSED'))", [runId]
  ));

  // Runs go in turn (the one whose first job still to end or to send was made
  // first): a run has the places the others leave, after their jobs in Slurm and
  // the jobs earlier runs have still to send, so one window is queued in all.
  async function placesOfOtherRuns(runId) {
    const rows = await db(conn => conn.query(
      "SELECT j.run_id, j.id, j.state, j.slurm_job_id, j.ingested FROM alphapulldown_feature_jobs j JOIN alphapulldown_feature_runs r ON r.id = j.run_id WHERE r.status <> 'stopped' AND j.state NOT IN ('COMPLETED', 'NOT_SENT', 'REFUSED')"
    ));
    const live = rows.filter(runPlan.isLive);
    const first = new Map();
    for (const j of live) {
      if (!first.has(Number(j.run_id)) || Number(j.id) < first.get(Number(j.run_id))) first.set(Number(j.run_id), Number(j.id));
    }
    const mine = first.get(Number(runId));
    return live.filter(j => {
      const other = Number(j.run_id);
      if (other === Number(runId)) return false;
      if (j.state === 'WAITING') return mine === undefined || first.get(other) < mine;
      return !j.ingested;
    }).length;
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

  // Is every sequence of this job being searched by another job now? (A job with something of its own to search is sent.)
  async function claimedElsewhere(job, workDir, seen) {
    const libraryDir = siteConfig.libraryDir();
    const claimFiles = await claimWatch.claimFilesOfFolder(libraryDir, workDir).catch(() => []);
    if (claimFiles.length === 0) return false;
    const ids = async () => {
      if (seen.ids === undefined) seen.ids = await queueOf(job.user_id).then(queue => (queue ? new Set(queue.jobs.map(q => q.jobId)) : null)).catch(() => null);
      return seen.ids;
    };
    for (const file of claimFiles) {
      if (!await claimWatch.isClaimed(libraryDir, file, { queueIds: ids })) return false;
    }
    return true;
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
      let room = runPlan.queueRoom(all, siteConfig.precomputeAtOnce());
      let refused = '';
      const seen = {};
      let deferred = 0;
      if (waiting.length > 0) room -= await placesOfOtherRuns(runId);
      for (const job of waiting) {
        const [run] = await db(conn => conn.query('SELECT status FROM alphapulldown_feature_runs WHERE id = ?', [runId]));
        if (!run || run.status === 'stopped' || refused) {
          await setState(job.id, 'NOT_SENT', refused);
          continue;
        }
        if (room <= 0) break;
        let workDir;
        try {
          await materialise(job);
          workDir = await fs.realpath(path.join(siteConfig.libraryDir(), job.run_dir));
        } catch (err) {
          refused = 'The job folder in the shared library could not be read.';
          await setState(job.id, 'REFUSED', refused);
          tell(refused);
          continue;
        }
        // another job (of any run) is searching this protein: this one is not sent now, and goes when that is over
        if (await claimedElsewhere(job, workDir, seen)) {
          deferred += 1;
          if (deferred >= MAX_DEFERRED) break;
          continue;
        }
        const answer = await coreApi.callModuleAsUser(job.user_id, 'slurm', 'POST', '/external/jobs', {
          body: { workDir, jobName: `ap-features-${runId}`, kind: JOB_KIND },
          timeoutMs: 60000
        });
        if (answer.ok) {
          await setState(job.id, 'PENDING', '', String(answer.data.jobId));
          await saveAttempt({ runId, jobId: job.id, slurmJobId: String(answer.data.jobId), byModule: true, state: 'PENDING', partition: '', node: '', startedAt: null, endedAt: null, lostSeconds: 0 }).catch(() => {});
          room -= 1;
          tell('');
        } else {
          const data = answer.data && typeof answer.data === 'object' ? answer.data : {};
          const text = slurm.refusalText({ message: typeof data.message === 'string' ? data.message : '', status: answer.status, error: answer.error });
          // it may be queued all the same: then the run is real and is kept
          const maybe = slurm.mayBeQueued(answer);
          await setState(job.id, maybe ? 'UNKNOWN' : 'REFUSED', text);
          await addEvent(runId, job.user_id, 'not sent', text);
          // a protein tried again on its own may ask for more memory than any
          // node has: its refusal says nothing about the other jobs
          if (await retryOfJob(job.id)) continue;
          refused = text;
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

  // What a batch's job wrote (timings.tsv); '' when it has written nothing.
  async function timingsOf(job, root) {
    try {
      return await files.readFile(root, path.join(root, job.run_dir, 'timings.tsv'), 'utf8', { maxBytes: MAX_TIMINGS_BYTES });
    } catch (err) {
      if (err.code !== 'ENOENT' && !err.outsideWorkspace) throw err;
      return '';
    }
  }

  // Reads what a job wrote about its proteins into the database.
  // waiting: the job is in the queue, so a protein it had started was cut off.
  // Returns whether it had started any, and the proteins it has newly failed on.
  async function readJob(job, root, ended, waiting, text) {
    const dir = path.join(root, job.run_dir);
    const names = JSON.parse(job.names_json);
    const rows = plan.parseTimings(text, { keepRunning: true }).filter(t => t.index <= names.length);
    const known = await db(conn => conn.query('SELECT name, status FROM alphapulldown_feature_results WHERE job_id = ?', [job.id]));
    const before = new Map(known.map(r => [r.name, r.status]));
    const at = seconds => (seconds ? new Date(seconds * 1000) : null);
    const samples = [];
    const failures = [];
    for (const t of rows) {
      const name = names[t.index - 1];
      let { status } = t;
      if (status === 'running') status = ended ? 'interrupted' : waiting ? 'requeued' : status;
      // a running one may have started again since the last look
      if (before.get(name) === status && status !== 'running') continue;
      const failed = status === 'failed' || status === 'oom';
      let error = '';
      if (failed) {
        const written = await tail(root, path.join(dir, 'logs', `${t.index}.log`), LOG_TAIL);
        error = retryRule.reason({ status, exit: t.exit, log: written });
        failures.push({ name, status, exit: t.exit, outOfMemory: retryRule.outOfMemory(status, written) });
      }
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
    return { started: rows.length > 0, failures };
  }

  const retryOfJob = async jobId => (await db(conn => conn.query('SELECT id FROM alphapulldown_feature_retries WHERE job_id = ?', [jobId]))).length > 0;
  const retriesOf = runId => db(conn => conn.query('SELECT * FROM alphapulldown_feature_retries WHERE run_id = ? ORDER BY id', [runId]));

  // A protein a batch failed on is tried once more, in a job of its own (with
  // more memory when memory is what it ran out of). The batch goes on with the
  // rest meanwhile. A job that was such a try is not tried again.
  async function retryOnce(runId, job, failures) {
    const wanted = failures.filter(f => f.exit !== retryRule.TIME_LIMIT_EXIT);
    if (wanted.length === 0 || !String(job.run_dir).startsWith(runsPrefix) || await retryOfJob(job.id)) return;
    const libraryDir = siteConfig.libraryDir();
    const [run] = await db(conn => conn.query('SELECT set_key FROM alphapulldown_feature_runs WHERE id = ?', [runId]));
    if (!libraryDir || !run) return;
    for (const failure of wanted) {
      // reserved first, so two looks at once make one try
      const made = await db(conn => conn.query(
        'INSERT IGNORE INTO alphapulldown_feature_retries (run_id, from_job_id, name) VALUES (?, ?, ?)',
        [runId, job.id, failure.name]
      ));
      if (!made || !Number(made.affectedRows)) continue;
      try {
        const own = file => files.readFile(libraryDir, path.join(libraryDir, job.run_dir, file), 'utf8', { maxBytes: MAX_TIMINGS_BYTES });
        const record = parseFasta(await own('msa_input.fasta')).find(r => r.header === failure.name);
        if (!record) throw new Error('its sequence is not in the batch folder');
        const [set] = await db(conn => conn.query('SELECT max_template_date FROM alphapulldown_library_feature_sets WHERE set_key = ?', [run.set_key]));
        const settings = await db(conn => serviceSettings.load(conn, (set && set.max_template_date) || new Date().toISOString().slice(0, 10)));
        const asked = retryRule.memoryOf(await own('submit.sh'));
        const memMB = retryRule.memoryMB({ asked, outOfMemory: failure.outOfMemory, setup: settings.msa_mem });
        // the folder the failed batch was building into
        const setDir = (await own('sets.txt').catch(() => '')).split('\n')[0] || paths.featureSetDir(libraryDir, run.set_key);
        const [id] = await prepareJobs({
          run: { id: runId }, proteins: [{ name: failure.name, length: record.sequence.length, sequence: record.sequence }],
          libraryDir, setDir, settings: { ...settings, msa_mem: `${memMB}M` },
          user: { id: job.user_id }, method: job.method, hardware: job.hardware
        });
        await db(conn => conn.query('UPDATE alphapulldown_feature_retries SET job_id = ?, memory_mb = ? WHERE from_job_id = ? AND name = ?', [id, memMB, job.id, failure.name]));
        await addEvent(runId, job.user_id, 'tried again', `${failure.name} on its own after batch ${job.id} failed on it${failure.outOfMemory ? ', which ran out of memory' : ''} (${Math.round(memMB / 1024)} GB)`);
      } catch (err) {
        console.error(`[alphapulldown] ${failure.name} of feature run ${runId} could not be set up to be tried again:`, err.message);
        await db(conn => conn.query('DELETE FROM alphapulldown_feature_retries WHERE from_job_id = ? AND name = ?', [job.id, failure.name]));
      }
    }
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

  const attemptsOf = runId => db(conn => conn.query('SELECT * FROM alphapulldown_feature_attempts WHERE run_id = ? ORDER BY id', [runId]));

  const saveAttempt = a => db(conn => conn.query(
    `INSERT INTO alphapulldown_feature_attempts (run_id, job_id, slurm_job_id, by_module, state, partition_name, node, started_at, ended_at, lost_seconds)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE state = VALUES(state), partition_name = VALUES(partition_name), node = VALUES(node), started_at = VALUES(started_at), ended_at = VALUES(ended_at), lost_seconds = VALUES(lost_seconds)`,
    [a.runId, a.jobId, a.slurmJobId, a.byModule ? 1 : 0, String(a.state || '').slice(0, 30), String(a.partition || '').slice(0, 60), String(a.node || '').slice(0, 100), a.startedAt || null, a.endedAt || null, Math.max(0, Math.round(a.lostSeconds || 0))]
  ));

  // Every job Slurm has now, not only those this module sent: a person may
  // have sent a batch's submit.sh again. null when Slurm cannot be asked.
  async function queueOf(userId) {
    let scope = 'all';
    let answer = await coreApi.callModuleAsUser(userId, 'slurm', 'GET', '/external/queue', { params: { scope } });
    if (!answer.ok && answer.status === 403) {
      scope = 'own';
      answer = await coreApi.callModuleAsUser(userId, 'slurm', 'GET', '/external/queue', { params: { scope } });
    }
    const list = answer.ok && answer.data && Array.isArray(answer.data.jobs) ? answer.data.jobs : null;
    if (!list) return null;
    const when = seconds => (Number(seconds) > 0 ? new Date(Number(seconds) * 1000) : null);
    return {
      scope,
      jobs: list.filter(q => q && q.jobId !== undefined && q.jobId !== null).map(q => ({
        jobId: String(q.jobId), name: String(q.name || ''), state: runPlan.stateWord(q.state), partition: String(q.partition || ''), node: String(q.nodes || ''), startedAt: when(q.startedAt)
      }))
    };
  }

  // Brings a run's jobs up to date. Returns { jobs, statusError, attempts,
  // queue, unassigned }. One look at a time per run; `now` asks again however
  // recent the last one was.
  async function refresh(runId, { now = false } = {}) {
    const key = Number(runId);
    let last = looked.get(key);
    if (!last || (!last.pending && (now || Date.now() - last.at >= everyMs))) {
      last = { at: Date.now(), pending: true };
      last.promise = look(key).finally(() => { last.pending = false; last.at = Date.now(); });
      looked.set(key, last);
    }
    const seen = await last.promise;
    return { ...seen, jobs: await jobsOf(key), attempts: await attemptsOf(key) };
  }

  async function look(runId) {
    let statusError = null;
    const libraryDir = siteConfig.libraryDir();
    const [run] = await db(conn => conn.query('SELECT status FROM alphapulldown_feature_runs WHERE id = ?', [runId]));
    const all = await jobsOf(runId);
    const attempts = new Map((await attemptsOf(runId)).map(a => [`${a.job_id}/${a.slurm_job_id}`, a]));
    const attemptOf = (job, id) => attempts.get(`${job.id}/${id}`);
    // Slurm's own list of what is there now: the truth for any job in it
    const queue = all.some(j => j.slurm_job_id && j.state !== 'COMPLETED') ? await queueOf(all[all.length - 1].user_id) : null;
    const inQueue = new Map((queue ? queue.jobs : []).map(q => [q.jobId, q]));
    const recorded = new Set(all.map(j => String(j.slurm_job_id || '')));
    // jobs of this run that no batch has recorded: somebody sent one again by hand
    const strangers = queue ? queue.jobs.filter(q => q.name === `ap-features-${runId}` && !recorded.has(q.jobId)) : [];
    const adopted = new Set();
    // an earlier version took 'preempted' for the end: those are asked about again
    const takenForEnded = j => j.state === 'PREEMPTED' && !Number(j.preempted_since);
    // (when Slurm's queue cannot be read, the job ids a batch's own files name are asked about one by one)
    const stray = j => !!j.ingested && !!j.slurm_job_id && NOT_FINISHED.includes(j.state) && (strangers.length > 0 || !queue);
    // an ended job that was never written down as an attempt
    const unwritten = j => !!j.ingested && !!j.slurm_job_id && NOT_FINISHED.includes(j.state) && !attemptOf(j, String(j.slurm_job_id));
    // A batch Slurm stopped for other work that was read to its end without
    // being sent again (before the module did that, or while it could not be
    // sure): its unanswered proteins are in no later batch, so nothing else
    // will search them.
    const mode = j => j.mode || 'features';
    const held = new Set();
    const uncovered = new Set();
    for (const j of all.slice().sort((a, b) => Number(b.id) - Number(a.id))) {
      if (['NOT_SENT', 'REFUSED'].includes(j.state)) continue;
      const names = JSON.parse(j.names_json || '[]').map(n => `${mode(j)}/${n}`);
      if (j.ingested && runPlan.PREEMPTED_STATES.includes(runPlan.stateWord(j.state)) && names.every(n => !held.has(n))) uncovered.add(Number(j.id));
      names.forEach(n => held.add(n));
    }
    let answered = null;
    if (uncovered.size > 0) {
      const rows = await db(conn => conn.query('SELECT job_id, name, status FROM alphapulldown_feature_results WHERE run_id = ?', [runId]));
      answered = new Set(rows.filter(r => ['ok', 'skipped', 'failed', 'oom'].includes(r.status)).map(r => `${r.job_id}/${r.name}`));
    }
    const leftBehind = j => uncovered.has(Number(j.id)) && !!run && run.status !== 'stopped' && !!queue
      && JSON.parse(j.names_json || '[]').some(n => !answered.has(`${j.id}/${n}`));
    for (const row of all.filter(j => !j.ingested || takenForEnded(j) || stray(j) || unwritten(j) || leftBehind(j))) {
      if (row.state === 'WAITING') continue;
      let job = row;
      const root = await rootOf(job, libraryDir);
      let { state } = job;
      let id = job.slurm_job_id ? String(job.slurm_job_id) : '';
      let text = null;
      const read = async () => {
        if (text === null) text = root ? await timingsOf(job, root) : '';
        return text;
      };
      // a job somebody sent again for this batch: the batch is theirs now
      let taken = false;
      if (stray(job) && root) {
        const seenIds = plan.parseAttempts(await read()).map(a => String(a.jobId));
        let found = strangers.find(q => seenIds.includes(q.jobId) && !adopted.has(q.jobId))
          || seenIds.map(seen => inQueue.get(seen)).find(q => q && q.jobId !== id && !adopted.has(q.jobId) && !recorded.has(q.jobId));
        if (!found && !queue) {
          for (const seen of seenIds.filter(x => x !== id && !adopted.has(x) && !recorded.has(x))) {
            const known = attemptOf(job, seen);
            if (known && plan.isTerminalState(known.state)) continue;
            const answer = await coreApi.callModuleAsUser(job.user_id, 'slurm', 'GET', `/external/job-state/${seen}`);
            const word = answer.ok && answer.data ? runPlan.stateWord(answer.data.state) : '';
            if ([...runPlan.WAITING_AGAIN, ...runPlan.RUNNING_STATES].includes(word)) {
              found = { jobId: seen, state: word, partition: '', node: '' };
              break;
            }
          }
        }
        if (found) {
          adopted.add(found.jobId);
          // the job this module sent stays on record, as sent by it
          if (id && !attemptOf(job, id)) {
            const old = { runId: job.run_id, jobId: job.id, slurmJobId: id, byModule: true, state, partition: '', node: '', startedAt: null, endedAt: null, lostSeconds: 0 };
            await saveAttempt(old);
            attempts.set(`${job.id}/${id}`, { ...old, by_module: 1, partition_name: '', started_at: null, ended_at: null, lost_seconds: 0 });
          }
          job = { ...job, slurm_job_id: found.jobId, state: found.state, ingested: 0 };
          ({ state } = job);
          id = found.jobId;
          taken = true;
          await db(conn => conn.query('UPDATE alphapulldown_feature_jobs SET slurm_job_id = ?, state = ?, ingested = 0 WHERE id = ?', [id, state, job.id]));
        }
      }
      const mine = id ? attemptOf(job, id) : null;
      const byModule = taken ? false : !mine || !!Number(mine.by_module);
      let slurmTimes = { startedAt: null, endedAt: null };
      const asked = () => !plan.isTerminalState(state) || takenForEnded(job) || taken || unwritten(job);
      if (id && asked()) {
        const live = inQueue.get(id);
        if (live) {
          state = live.state;
        } else {
          const answer = await coreApi.callModuleAsUser(job.user_id, 'slurm', 'GET', byModule ? `/external/jobs/${id}` : `/external/job-state/${id}`);
          if (answer.ok) {
            state = String(answer.data.state || state).slice(0, 30);
            slurmTimes = { startedAt: Number(answer.data.startedAt) > 0 ? new Date(Number(answer.data.startedAt) * 1000) : null, endedAt: Number(answer.data.endedAt) > 0 ? new Date(Number(answer.data.endedAt) * 1000) : null };
            job = { ...job, restartedBySlurm: Number(answer.data.restarts) || 0 };
          } else statusError = `The Slurm module could not say how the jobs are doing: ${answer.error}`;
        }
      }
      const restartedBySlurm = Number(job.restartedBySlurm) || 0;
      let preemptedSince = 0;
      // Only when the cluster's queue could not be read: Slurm may call a job
      // preempted a while before the new start of one it put back in the queue.
      if (!queue && job.slurm_job_id && /^(PREEMPTED|REQUEUED|NODE_FAIL)/.test(state)) {
        const now = Math.floor(Date.now() / 1000);
        preemptedSince = Number(job.preempted_since) || now;
        if (now - preemptedSince < PREEMPTED_GRACE_SECONDS) state = 'REQUEUED';
      }
      const ended = state !== 'UNKNOWN' && (plan.isTerminalState(state) || !job.slurm_job_id);
      const waiting = !ended && runPlan.WAITING_AGAIN.includes(state);
      let started = false;
      let restarts = null;
      if (root && state !== 'NOT_SENT') {
        const found = await readJob(job, root, ended, waiting, await read());
        ({ started } = found);
        restarts = await restartsOf(job, root);
        if (run && run.status !== 'stopped' && job.mode !== 'templates') await retryOnce(runId, job, found.failures);
      }
      // in the queue after having started means it was put back there
      const requeues = Math.max(
        Number(job.requeues) || 0,
        restartedBySlurm,
        (restarts || 0) + (waiting && (started || restarts !== null) ? 1 : 0),
        state === 'REQUEUED' ? 1 : 0
      );
      // a job put back in the queue as the run was stopped is cancelled again
      if (run && run.status === 'stopped' && waiting && requeues > 0 && byModule) {
        await coreApi.callModuleAsUser(job.user_id, 'slurm', 'POST', `/external/jobs/${job.slurm_job_id}/cancel`, { body: { pendingOnly: true } });
      }
      let { message } = job;
      if (state !== job.state && state !== 'COMPLETED' && ended && root) {
        message = (await tail(root, path.join(root, job.run_dir, 'slurm.err'))) || message;
      }
      // Slurm took the job off the cluster for other work (or its node failed):
      // that is not the proteins' fault and nothing was lost but the protein it
      // was on, so the batch is sent again, as a new Slurm job (what it had
      // finished is skipped). Only when this look is the first to see it end,
      // the run is not stopped and no job of the run is waiting that no batch
      // has yet (somebody may have sent this very batch again by hand).
      const again = ended && (!row.ingested || leftBehind(row)) && !taken && !!queue && byModule
        && runPlan.PREEMPTED_STATES.includes(runPlan.stateWord(state)) && !!run && run.status !== 'stopped'
        && strangers.every(q => adopted.has(q.jobId));
      await db(conn => conn.query(
        'UPDATE alphapulldown_feature_jobs SET state = ?, message = ?, ingested = ?, requeues = ?, preempted_since = ? WHERE id = ?',
        [again ? 'WAITING' : state, again ? '' : message.slice(-600), ended && !again ? 1 : 0, requeues, preemptedSince, job.id]
      ));
      if (again) await addEvent(runId, job.user_id, 'sent again', `batch ${job.id}: Slurm stopped job ${id} for other work (${state.toLowerCase()})`);
      // Which Slurm jobs worked on the batch, and how each ended
      if (root && id) await writeAttempts({ job, id, state, byModule, live: inQueue, times: slurmTimes, text: await read(), known: attempts, asking: job.user_id });
    }
    const unassigned = strangers.filter(q => !adopted.has(q.jobId)).map(q => ({ jobId: q.jobId, state: q.state, partition: q.partition, node: q.node }));
    return { statusError, queue: queue ? { scope: queue.scope } : null, unassigned };
  }

  // Writes down every Slurm job the batch's own files name, with how it stands.
  async function writeAttempts({ job, id, state, byModule, live, times, text, known, asking }) {
    const seen = plan.parseAttempts(text);
    const ids = new Set([id, ...seen.map(a => String(a.jobId))]);
    for (const one of ids) {
      const before = known.get(`${job.id}/${one}`);
      const fromFile = seen.find(a => String(a.jobId) === one);
      let there = one === id ? state : before ? before.state : '';
      let ends = one === id ? times.endedAt : before ? before.ended_at : null;
      let starts = one === id ? times.startedAt : before ? before.started_at : null;
      const queued = live.get(one);
      // one nothing has said how it ended (or when): ask Slurm
      const missingEnd = !!before && plan.isTerminalState(before.state) && !before.ended_at && !/^COMPLETED/.test(before.state);
      if (one !== id && !queued && (!before || !plan.isTerminalState(before.state) || missingEnd) && !NOT_ASKED_AGAIN.includes(there)) {
        const answer = await coreApi.callModuleAsUser(asking, 'slurm', 'GET', before && Number(before.by_module) ? `/external/jobs/${one}` : `/external/job-state/${one}`);
        if (answer.ok && answer.data && answer.data.state) {
          there = String(answer.data.state).slice(0, 30);
          starts = Number(answer.data.startedAt) > 0 ? new Date(Number(answer.data.startedAt) * 1000) : starts;
          ends = Number(answer.data.endedAt) > 0 ? new Date(Number(answer.data.endedAt) * 1000) : ends;
        } else there = 'UNKNOWN';
      }
      if (queued) {
        there = queued.state;
        starts = queued.startedAt || starts;
      }
      if (!there) continue;
      const finished = plan.isTerminalState(there);
      if (!starts && fromFile && fromFile.start) starts = new Date(fromFile.start * 1000);
      const end = ends ? ends.getTime() / 1000 : fromFile ? fromFile.last : 0;
      // the searching a stop from outside cut off
      const cut = finished && !/^COMPLETED/.test(there) && fromFile && end
        ? fromFile.open.reduce((n, o) => n + (o.began ? Math.max(0, end - o.began) : 0), 0)
        : (before ? Number(before.lost_seconds) || 0 : 0);
      const row = {
        runId: job.run_id, jobId: job.id, slurmJobId: one, byModule: before ? !!Number(before.by_module) : one === id && byModule,
        state: there, partition: queued ? queued.partition : before ? before.partition_name : '', node: (queued && queued.node) || (fromFile && fromFile.node) || (before ? before.node : ''),
        startedAt: starts, endedAt: finished ? ends : null, lostSeconds: cut
      };
      const same = before && before.state === row.state && Number(before.lost_seconds) === Math.round(row.lostSeconds) && before.node === row.node && before.partition_name === row.partition;
      if (!same) {
        await saveAttempt(row);
        known.set(`${job.id}/${one}`, { ...row, ...{ by_module: row.byModule ? 1 : 0, partition_name: row.partition, started_at: row.startedAt, ended_at: row.endedAt, lost_seconds: row.lostSeconds } });
      }
    }
  }

  // Jobs prepared earlier and never sent are not sent by a later start.
  const dropWaiting = async runId => {
    await db(conn => conn.query("UPDATE alphapulldown_feature_jobs SET state = 'NOT_SENT' WHERE run_id = ? AND state = 'WAITING'", [runId]));
    await dropInputs(runId);
  };

  // Stops the run from sending more: jobs not yet sent are dropped, jobs Slurm still has PENDING are cancelled.
  // Unless all is set, a job that is RUNNING is not cancelled: it finishes and its protein's features are kept.
  async function cancel(runId, { all = false } = {}) {
    const failures = [];
    // what Slurm says now, so that a job that started a moment ago is not taken for a waiting one
    await refresh(runId, { now: true }).catch(() => null);
    const sent = new Map((await attemptsOf(runId)).map(a => [`${a.job_id}/${a.slurm_job_id}`, a]));
    for (const job of await jobsOf(runId)) {
      if (job.state === 'WAITING' && !sending.has(runId)) await setState(job.id, 'NOT_SENT');
      if (!job.slurm_job_id || plan.isTerminalState(job.state)) continue;
      if (!all && !runPlan.WAITING_AGAIN.includes(runPlan.stateWord(job.state))) continue;
      const attempt = sent.get(`${job.id}/${job.slurm_job_id}`);
      if (attempt && !Number(attempt.by_module)) {
        // not sent by this module: Slurm would not take its word for it
        failures.push(`job ${job.slurm_job_id} was sent by hand, so it has to be stopped in Slurm`);
        continue;
      }
      // "Cancel not running": only a job that has not started; "Cancel all": every job, a running one too
      const answer = await coreApi.callModuleAsUser(job.user_id, 'slurm', 'POST', `/external/jobs/${job.slurm_job_id}/cancel`, all ? undefined : { body: { pendingOnly: true } });
      if (!answer.ok && answer.status !== 409) {
        failures.push(`job ${job.slurm_job_id}: ${answer.status === 503 && answer.data && answer.data.reason === 'launcher_outdated' ? "the Slurm module's launcher is out of date, so nothing was cancelled" : answer.error}`);
      }
    }
    await dropInputs(runId);
    return failures;
  }

  // Jobs not finished that still write into a proteome's own feature set are
  // turned to the shared store, so their remaining proteins skip what is there
  // and add to it. Each file is replaced whole; the order is such that a
  // protein starting in between still writes something that can be read.
  async function retarget(libraryDir, storeDir, settings) {
    const rows = await db(conn => conn.query("SELECT * FROM alphapulldown_feature_jobs WHERE mode = 'features' AND ingested = 0 AND run_dir <> ''"));
    let turned = 0;
    for (const job of rows) {
      if (plan.isTerminalState(job.state) || !String(job.run_dir).startsWith(runsPrefix)) continue;
      const dir = path.join(libraryDir, job.run_dir);
      const own = file => files.readFile(libraryDir, path.join(dir, file), 'utf8', { maxBytes: MAX_TIMINGS_BYTES });
      try {
        // (a job not sent yet may have no folder: it is turned once it has one)
        const listed = await own('sets.txt').catch(err => {
          if (err.code === 'ENOENT') return '';
          throw err;
        });
        const sets = listed.split('\n').filter(Boolean);
        if (sets.length !== 1 || sets[0] === storeDir) continue;
        const names = (await own('msa_names.txt')).split('\n').filter(Boolean);
        const records = new Map(parseFasta(await own('msa_input.fasta')).map(r => [r.header, r.sequence]));
        if (!names.every(name => records.has(name))) continue;
        const proteins = names.map(name => ({ name, length: records.get(name).length, sequence: records.get(name), outDir: storeDir }));
        const written = plan.buildRunFiles({
          slug: `ap-features-${job.run_id}`, settings: { ...settings, ...siteConfig.mambaSettings() }, email: '',
          resources: runPlan.batchResources(settings, proteins.length, 0), proteins, featuresDir: '', redo: false, service: true,
          origin: { method: 'jackhmmer', kind: 'precompute', runId: Number(job.run_id), userId: Number(job.user_id) }
        });
        const order = ['msa_stems.txt', 'msa_sha.txt', ...Object.keys(written).filter(n => n.startsWith('index/')), 'capture_env.py', 'run_one.sh', 'sets.txt', 'msa_targets.txt'];
        for (const name of order) {
          const file = path.join(dir, name);
          await files.writeFile(libraryDir, `${file}.new`, written[name], { mode: name.endsWith('.sh') ? 0o755 : 0o644, exact: true });
          await fs.rename(`${file}.new`, file);
        }
        turned += 1;
      } catch (err) {
        console.error(`[alphapulldown] feature job ${job.id} could not be turned to the shared store:`, err.message);
      }
    }
    return turned;
  }

  // Size on disk of the features of `proteins` ({ name, sequence }) in a set.
  async function sizeOf(libraryDir, key, proteins) {
    const dir = paths.featureSetDir(libraryDir, key);
    const inStore = paths.STORE_KEY.test(key);
    let bytes = 0;
    let found = 0;
    for (const { name, sequence } of proteins) {
      const stem = inStore ? msaStore.stemOf(reuse.shaOf(sequence)) : name;
      const info = await fs.lstat(path.join(dir, `${stem}_af3_input.json.xz`)).catch(() => null);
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
    // runs with jobs waiting to be sent, or with jobs not read to their end (a
    // failed protein is then tried again with nobody looking at the page)
    const rows = await db(conn => conn.query("SELECT DISTINCT j.run_id FROM alphapulldown_feature_jobs j JOIN alphapulldown_feature_runs r ON r.id = j.run_id WHERE (j.state = 'WAITING' OR (j.slurm_job_id IS NOT NULL AND j.ingested = 0)) AND r.status <> 'stopped'"));
    for (const { run_id: runId } of rows) {
      if (sending.has(Number(runId))) continue;
      await refresh(Number(runId));
      await send(Number(runId));
    }
  }

  return { topUp, retarget, exclusive, dropWaiting, addEvent, jobsOf, attemptsOf, retriesOf, resultsOf, prepareJobs, discard, send, launch, refresh, cancel, sizeOf, isSending: id => sending.has(id), provenance };
};
