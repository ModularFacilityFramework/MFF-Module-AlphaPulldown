// The Slurm jobs of a project's MSA run: one for each protein still to search, so the run uses every free CPU
// (the order of 21/12/2026). The run stays one run: this module sends its jobs as the run's limit of jobs in Slurm
// together allows (shortest proteins first), follows them, and tells the run's own row how it stands.
// The jobs are the run's owner's: they are sent, read and cancelled in the owner's name.
const plan = require('./msaPlan');
const siteConfig = require('./siteConfig');
const slurm = require('./slurmClient');
const claimWatch = require('./claimWatch');

const { toDate } = slurm;
// a run's jobs are read from Slurm at most this often, whoever asks
const LOOK_EVERY_MS = 5000;
// jobs sent to Slurm, or cancelled, this many at a time
const SEND_AT_ONCE = 10;
// of the jobs waiting, no more than this many have their sequence's claim looked at in one step
const MAX_CLAIM_LOOKS = 400;

const RUNNING = ['RUNNING', 'COMPLETING', 'CONFIGURING'];
// the words of a job that ended badly, worst first, for the state the run takes
const BAD = ['OUT_OF_MEMORY', 'TIMEOUT', 'NODE_FAIL', 'BOOT_FAIL', 'DEADLINE', 'FAILED', 'PREEMPTED', 'CANCELLED'];

const word = state => String(state || '').trim().split(/[\s+]/)[0].toUpperCase();
const live = job => job.state === 'WAITING' || (!!job.slurm_job_id && !plan.isTerminalState(job.state));

// The state a run takes from its jobs, and when it began and ended.
function runStateOf(jobs, { startedAt = null, endedAt = null } = {}) {
  if (jobs.length === 0) return null;
  const going = jobs.filter(live);
  if (going.length > 0) return { state: going.some(j => RUNNING.includes(word(j.state))) ? 'RUNNING' : 'PENDING', startedAt, endedAt: null };
  const bad = BAD.find(w => jobs.some(j => word(j.state) === w));
  return { state: bad || 'COMPLETED', startedAt, endedAt };
}

function summaryOf(jobs) {
  const count = test => jobs.filter(test).length;
  return {
    total: jobs.length,
    waiting: count(j => j.state === 'WAITING'),
    queued: count(j => !!j.slurm_job_id && ['PENDING', 'REQUEUED'].includes(word(j.state))),
    running: count(j => RUNNING.includes(word(j.state))),
    done: count(j => word(j.state) === 'COMPLETED'),
    failed: count(j => !!j.slurm_job_id && plan.isTerminalState(j.state) && word(j.state) !== 'COMPLETED')
  };
}

function createMsaJobs(coreApi, db, { atOnce = () => siteConfig.precomputeAtOnce() } = {}) {
  const stepping = new Set();
  const looked = new Map();

  const jobsOf = runId => db(conn => conn.query('SELECT * FROM alphapulldown_msa_jobs WHERE run_id = ? ORDER BY length, protein_index', [runId]));

  // the counts of the run's jobs as stored, with when Slurm was last asked about them (null: not since this server started)
  const summary = async runId => ({ ...summaryOf(await jobsOf(runId)), readAt: looked.has(Number(runId)) ? new Date(looked.get(Number(runId))).toISOString() : null });

  // rows: [{ index, length, workDir }]
  async function add(runId, rows, { jobName, scienceProjectId }) {
    const chunk = 200;
    for (let at = 0; at < rows.length; at += chunk) {
      const part = rows.slice(at, at + chunk);
      await db(conn => conn.query(
        `INSERT INTO alphapulldown_msa_jobs (run_id, protein_index, length, work_dir, job_name, science_project_id) VALUES ${part.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`,
        part.flatMap(r => [runId, r.index, r.length, r.workDir, jobName, scienceProjectId || null])
      ));
    }
  }

  // rows with a claimFile: where the claim on that protein's sequence is (the sender looks there)
  async function addClaims(runId, rows) {
    const some = rows.filter(r => r.claimFile);
    for (let at = 0; at < some.length; at += 200) {
      const part = some.slice(at, at + 200);
      await db(conn => conn.query(
        `INSERT INTO alphapulldown_msa_job_claims (run_id, protein_index, claim_file) VALUES ${part.map(() => '(?, ?, ?)').join(', ')}`,
        part.flatMap(r => [runId, r.index, r.claimFile])
      ));
    }
  }

  const forget = async runId => {
    await db(conn => conn.query('DELETE FROM alphapulldown_msa_job_claims WHERE run_id = ?', [runId]));
    await db(conn => conn.query('DELETE FROM alphapulldown_msa_jobs WHERE run_id = ?', [runId]));
  };

  // Reads the live jobs, sends the waiting ones as far as the limit allows, and puts the run's state right.
  // Returns the run's new state (null when the run has no jobs of this kind).
  // Every job Slurm has now for the owner (the truth for any job in it), by id; null when Slurm cannot be asked.
  async function queueOf(owner) {
    let answer = await withTimeout(coreApi.callModuleAsUser(owner, 'slurm', 'GET', '/external/queue', { params: { scope: 'all' } }));
    if (answer && !answer.ok && answer.status === 403) answer = await withTimeout(coreApi.callModuleAsUser(owner, 'slurm', 'GET', '/external/queue', { params: { scope: 'own' } }));
    const list = answer && answer.ok && answer.data && Array.isArray(answer.data.jobs) ? answer.data.jobs : null;
    if (!list) return null;
    const queue = new Map();
    for (const q of list) {
      if (q && q.jobId !== undefined && q.jobId !== null) queue.set(String(q.jobId), { id: String(q.jobId), name: String(q.name || ''), state: word(q.state), startedAt: toDate(q.startedAt) });
    }
    return queue;
  }

  // A Slurm module that does not answer must not hold the run's step for ever.
  const withTimeout = (promise, ms = 30000) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Slurm did not answer in time')), ms).unref())]);

  // What went wrong the last time the run's jobs were read or sent, for the card ('' when nothing).
  const trouble = new Map();
  const lastTrouble = runId => trouble.get(Number(runId)) || '';

  async function step(run, { force = false } = {}) {
    const runId = Number(run.id);
    if (stepping.has(runId)) return null;
    if (!force && Date.now() - (looked.get(runId) || 0) < LOOK_EVERY_MS) return null;
    stepping.add(runId);
    looked.set(runId, Date.now());
    try {
      const owner = Number(run.owner_id);
      const token = { asUser: owner };
      const [fresh] = await db(conn => conn.query('SELECT * FROM alphapulldown_msa_runs WHERE id = ?', [runId]));
      if (!fresh || plan.isTerminalState(fresh.state)) return null;
      const jobs = await jobsOf(runId);
      if (jobs.length === 0) return null;
      let started = fresh.started_at;
      let ended = null;
      let problem = '';
      const queue = await queueOf(owner).catch(err => { problem = `Slurm's queue could not be read: ${err.message}`; return null; });
      if (!queue && !problem) problem = "Slurm's queue could not be read, so no job is sent now.";
      const setState = async (job, state) => {
        if (state !== job.state) await db(conn => conn.query('UPDATE alphapulldown_msa_jobs SET state = ? WHERE id = ?', [state, job.id]));
        job.state = state;
      };
      for (const job of jobs.filter(j => !!j.slurm_job_id && !plan.isTerminalState(j.state))) {
        const seen = queue ? queue.get(String(job.slurm_job_id)) : null;
        if (seen) {
          await setState(job, seen.state.slice(0, 30));
          if (seen.startedAt && (!started || seen.startedAt < new Date(started))) started = seen.startedAt;
          continue;
        }
        const status = await withTimeout(slurm.getJobStatus(coreApi, token, job.slurm_job_id)).catch(err => ({ success: false, status: 0, error: err.message }));
        if (status.success && status.state) {
          await setState(job, String(status.state).slice(0, 30));
          const began = toDate(status.startedAt);
          const over = toDate(status.endedAt);
          if (began && (!started || began < new Date(started))) started = began;
          if (over && (!ended || over > ended)) ended = over;
        } else if (status.status === 404 && queue) {
          // not in Slurm's queue and Slurm's records do not know it: it has ended without a word
          await setState(job, 'CANCELLED');
        } else {
          problem = `Slurm could not say how job ${job.slurm_job_id} is doing: ${status.error || status.status}`;
        }
      }
      // What is in Slurm under a protein's name is that protein's job, sent by anybody: it is taken up, never sent again.
      const byName = new Map();
      if (queue) {
        const recorded = new Set(jobs.map(j => String(j.slurm_job_id || '')));
        for (const q of queue.values()) if (!plan.isTerminalState(q.state) && !recorded.has(q.id)) byName.set(q.name, q);
      }
      let room = Math.max(0, atOnce() - jobs.filter(j => !!j.slurm_job_id && !plan.isTerminalState(j.state)).length);
      const cancelling = fresh.state === 'CANCELLING';
      const toSend = [];
      const claimFiles = new Map((await db(conn => conn.query('SELECT protein_index, claim_file FROM alphapulldown_msa_job_claims WHERE run_id = ?', [runId]))).map(r => [r.protein_index, r.claim_file]));
      let scanned = 0;
      for (const job of jobs.filter(j => j.state === 'WAITING')) {
        if (cancelling || !queue) break;
        const there = byName.get(`${job.job_name}-${job.protein_index}`);
        if (there) {
          byName.delete(there.name);
          job.slurm_job_id = there.id;
          job.state = there.state.slice(0, 30);
          await db(conn => conn.query('UPDATE alphapulldown_msa_jobs SET slurm_job_id = ?, state = ? WHERE id = ?', [job.slurm_job_id, job.state, job.id]));
          room -= 1;
          continue;
        }
        if (room <= 0) continue;
        // another job is searching this protein's sequence now: this one is not sent, and goes when that is over
        if (scanned < MAX_CLAIM_LOOKS) {
          scanned += 1;
          if (await claimWatch.isClaimed(siteConfig.libraryDir(), claimFiles.get(job.protein_index), { queueIds: new Set(queue.keys()) })) continue;
        }
        toSend.push(job);
        room -= 1;
      }
      // sent a few at a time: 50 jobs one after the other kept the card waiting for seconds
      const answer = { missing: false };
      for (let at = 0; at < toSend.length && !answer.missing; at += SEND_AT_ONCE) {
        // a Cancel that came while this was going: nothing more is sent
        const [now] = await db(conn => conn.query('SELECT state FROM alphapulldown_msa_runs WHERE id = ?', [runId]));
        if (!now || now.state === 'CANCELLING' || plan.isTerminalState(now.state)) break;
        await Promise.all(toSend.slice(at, at + SEND_AT_ONCE).map(async job => {
          const sent = await withTimeout(slurm.submitJob(coreApi, token, { workDir: job.work_dir, jobName: job.job_name, projectId: job.science_project_id }), 70000)
            .catch(err => ({ success: false, mayBeQueued: true, status: 0, error: err.message }));
          if (sent.success) {
            job.slurm_job_id = String(sent.jobId);
            job.state = 'PENDING';
            await db(conn => conn.query('UPDATE alphapulldown_msa_jobs SET slurm_job_id = ?, state = ? WHERE id = ?', [job.slurm_job_id, job.state, job.id]));
          } else {
            // refused (or no answer: it may be queued, so it is never sent again by itself)
            job.state = 'FAILED';
            job.message = (sent.mayBeQueued ? 'Slurm gave no answer, so this job may be queued: check Slurm before restarting. ' : '') + slurm.refusalText(sent).slice(0, 250);
            await db(conn => conn.query('UPDATE alphapulldown_msa_jobs SET state = ?, message = ? WHERE id = ?', [job.state, job.message, job.id]));
            if (sent.mayBeQueued) answer.missing = true;
          }
        }));
      }
      trouble.set(runId, problem);
      let next = runStateOf(jobs, { startedAt: started, endedAt: ended || new Date() });
      if (next && cancelling) next = next.endedAt && !jobs.some(live) ? { ...next, state: 'CANCELLED' } : { ...next, state: 'CANCELLING' };
      if (next) {
        await db(conn => conn.query('UPDATE alphapulldown_msa_runs SET state = ?, started_at = ?, ended_at = ? WHERE id = ? AND state NOT IN (\'CANCELLED\')', [next.state, next.startedAt, next.endedAt, runId]));
      }
      return next ? next.state : null;
    } catch (err) {
      trouble.set(runId, `The run's jobs could not be read: ${err.message}`);
      console.error(`[alphapulldown] reading the jobs of MSA run ${runId} failed: ${err.stack || err.message}`);
      return null;
    } finally {
      stepping.delete(runId);
    }
  }

  // Cancels every live job of the run and everything not sent yet. Returns what could not be cancelled.
  // Stops the run from sending anything more: the jobs not yet sent are dropped, and the jobs Slurm still has PENDING
  // are cancelled. "Cancel not running" (the default): a job that is RUNNING in Slurm is not cancelled, it finishes and its
  // protein's features are kept. all: "Cancel all including running": every job of the run is cancelled, running ones too.
  // The run reads CANCELLING until the last job has ended (step puts it right). Returns what could not be cancelled.
  async function cancel(run, { all = false } = {}) {
    const runId = Number(run.id);
    const owner = Number(run.owner_id);
    const failures = [];
    await db(conn => conn.query("UPDATE alphapulldown_msa_runs SET state = 'CANCELLING', ended_at = NULL WHERE id = ?", [runId]));
    await db(conn => conn.query("UPDATE alphapulldown_msa_jobs SET state = 'CANCELLED' WHERE run_id = ? AND slurm_job_id IS NULL AND state = 'WAITING'", [runId]));
    // what Slurm says now decides which are pending: a stored state may be old, and a running job is not touched
    const queue = await queueOf(owner).catch(() => null);
    // (each cancel asks for pending jobs only, so a job that started since is never touched)
    const pending = (await jobsOf(runId)).filter(j => !!j.slurm_job_id && !plan.isTerminalState(j.state) && (all || !queue || ['PENDING', 'REQUEUED'].includes((queue.get(String(j.slurm_job_id)) || {}).state)));
    for (let at = 0; at < pending.length; at += SEND_AT_ONCE) {
      await Promise.all(pending.slice(at, at + SEND_AT_ONCE).map(async job => {
        const result = await slurm.cancelJob(coreApi, { asUser: owner }, job.slurm_job_id, { pendingOnly: !all });
        if (!result.success) failures.push(`job ${job.slurm_job_id}: ${result.error}`);
      }));
    }
    // some job could not be cancelled: the run is not cancelling after all, and can be cancelled again
    if (failures.length > 0) await db(conn => conn.query('UPDATE alphapulldown_msa_runs SET state = ? WHERE id = ?', [run.state, runId]));
    return failures;
  }

  // Every minute: the runs that have jobs not finished.
  async function topUp() {
    const rows = await db(conn => conn.query(
      `SELECT DISTINCT r.* FROM alphapulldown_msa_runs r JOIN alphapulldown_msa_jobs j ON j.run_id = r.id
       WHERE r.state NOT IN (${plan.TERMINAL_STATES.map(() => '?').join(', ')})`, plan.TERMINAL_STATES
    ));
    for (const run of rows) await step(run, { force: true });
  }

  return { jobsOf, summary, add, addClaims, forget, step, cancel, topUp, lastTrouble };
}

module.exports = createMsaJobs;
module.exports.runStateOf = runStateOf;
module.exports.summaryOf = summaryOf;
