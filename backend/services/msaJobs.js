// The Slurm jobs of a project's MSA run: one for each protein still to search, so the run uses every free CPU
// (the order of 21/12/2026). The run stays one run: this module sends its jobs as the run's limit of jobs in Slurm
// together allows (shortest proteins first), follows them, and tells the run's own row how it stands.
// The jobs are the run's owner's: they are sent, read and cancelled in the owner's name.
const plan = require('./msaPlan');
const siteConfig = require('./siteConfig');
const slurm = require('./slurmClient');

const { toDate } = slurm;
// a run's jobs are read from Slurm at most this often, whoever asks
const LOOK_EVERY_MS = 15000;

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

  const summary = async runId => summaryOf(await jobsOf(runId));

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

  const forget = runId => db(conn => conn.query('DELETE FROM alphapulldown_msa_jobs WHERE run_id = ?', [runId]));

  // Reads the live jobs, sends the waiting ones as far as the limit allows, and puts the run's state right.
  // Returns the run's new state (null when the run has no jobs of this kind).
  async function step(run, { force = false } = {}) {
    const runId = Number(run.id);
    if (stepping.has(runId)) return null;
    if (!force && Date.now() - (looked.get(runId) || 0) < LOOK_EVERY_MS) return null;
    stepping.add(runId);
    looked.set(runId, Date.now());
    try {
      const token = { asUser: Number(run.owner_id) };
      const [fresh] = await db(conn => conn.query('SELECT * FROM alphapulldown_msa_runs WHERE id = ?', [runId]));
      if (!fresh || plan.isTerminalState(fresh.state)) return null;
      const jobs = await jobsOf(runId);
      if (jobs.length === 0) return null;
      let started = fresh.started_at;
      let ended = null;
      for (const job of jobs.filter(j => !!j.slurm_job_id && !plan.isTerminalState(j.state))) {
        const status = await slurm.getJobStatus(coreApi, token, job.slurm_job_id);
        // Slurm does not know the job any more: it has ended without a word
        const state = status.success && status.state ? String(status.state).slice(0, 30) : (status.status === 404 ? 'CANCELLED' : job.state);
        if (state !== job.state) await db(conn => conn.query('UPDATE alphapulldown_msa_jobs SET state = ? WHERE id = ?', [state, job.id]));
        job.state = state;
        if (status.success) {
          const began = toDate(status.startedAt);
          const over = toDate(status.endedAt);
          if (began && (!started || began < new Date(started))) started = began;
          if (over && (!ended || over > ended)) ended = over;
        }
      }
      let room = Math.max(0, atOnce() - jobs.filter(j => !!j.slurm_job_id && !plan.isTerminalState(j.state)).length);
      const cancelling = fresh.state === 'CANCELLING';
      for (const job of jobs.filter(j => j.state === 'WAITING')) {
        if (cancelling || room <= 0) break;
        const sent = await slurm.submitJob(coreApi, token, { workDir: job.work_dir, jobName: job.job_name, projectId: job.science_project_id });
        if (sent.success) {
          job.slurm_job_id = String(sent.jobId);
          job.state = 'PENDING';
          await db(conn => conn.query('UPDATE alphapulldown_msa_jobs SET slurm_job_id = ?, state = ? WHERE id = ?', [job.slurm_job_id, job.state, job.id]));
          room -= 1;
        } else {
          // refused (or no answer: it may be queued, so it is never sent again by itself)
          job.state = 'FAILED';
          job.message = (sent.mayBeQueued ? 'Slurm gave no answer, so this job may be queued: check Slurm before restarting. ' : '') + slurm.refusalText(sent).slice(0, 250);
          await db(conn => conn.query('UPDATE alphapulldown_msa_jobs SET state = ?, message = ? WHERE id = ?', [job.state, job.message, job.id]));
          if (sent.mayBeQueued) break;
        }
      }
      let next = runStateOf(jobs, { startedAt: started, endedAt: ended || new Date() });
      if (next && cancelling) next = next.endedAt && !jobs.some(live) ? { ...next, state: 'CANCELLED' } : { ...next, state: 'CANCELLING' };
      if (next) {
        await db(conn => conn.query('UPDATE alphapulldown_msa_runs SET state = ?, started_at = ?, ended_at = ? WHERE id = ? AND state NOT IN (\'CANCELLED\')', [next.state, next.startedAt, next.endedAt, runId]));
      }
      return next ? next.state : null;
    } finally {
      stepping.delete(runId);
    }
  }

  // Cancels every live job of the run and everything not sent yet. Returns what could not be cancelled.
  async function cancel(run) {
    const runId = Number(run.id);
    const owner = Number(run.owner_id);
    const failures = [];
    const jobs = await jobsOf(runId);
    // The run reads CANCELLING until Slurm says every job has really ended (step puts it right), and nothing is sent meanwhile.
    await db(conn => conn.query("UPDATE alphapulldown_msa_runs SET state = 'CANCELLING', ended_at = NULL WHERE id = ?", [runId]));
    await db(conn => conn.query("UPDATE alphapulldown_msa_jobs SET state = 'CANCELLED' WHERE run_id = ? AND slurm_job_id IS NULL AND state = 'WAITING'", [runId]));
    for (const job of jobs.filter(j => !!j.slurm_job_id && !plan.isTerminalState(j.state))) {
      const result = await slurm.cancelJob(coreApi, { asUser: owner }, job.slurm_job_id);
      if (!result.success) failures.push(`job ${job.slurm_job_id}: ${result.error}`);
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

  return { jobsOf, summary, add, forget, step, cancel, topUp };
}

module.exports = createMsaJobs;
module.exports.runStateOf = runStateOf;
module.exports.summaryOf = summaryOf;
