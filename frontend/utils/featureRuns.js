// Words and figures for the precomputed features of a proteome.
import { count } from './libraryFormat';

export const STATE_WORDS = {
  running: 'running', stopping: 'stopping', stopped: 'cancelled', finished: 'finished', interrupted: 'interrupted'
};
export const isGoing = run => !!run && (run.state === 'running' || run.state === 'stopping');

// Each protein once: done, in progress, waiting (or left) and failed. A running
// job works on one protein, also while it is still starting up and has not
// said which, so the running jobs count too.
export function proteinsLine(run) {
  const c = run.counts;
  const open = c.total - c.done - c.failed;
  const busy = isGoing(run) ? Math.min(open, Math.max(c.running, run.jobs.running)) : 0;
  const inProgress = isGoing(run) ? `${count(busy)} in progress, ` : '';
  return `Proteins: ${count(c.done)} done, ${inProgress}${count(open - busy)} ${run.state === 'running' ? 'waiting' : 'left'}, ${count(c.failed)} failed`;
}

// What earlier versions recorded when Slurm put a job of the run back in the queue.
export const timesRequeued = n => `put back in the queue ${count(n)} ${n === 1 ? 'time' : 'times'}`;

// How often Slurm stopped one of the run's jobs for other work. Such a job is not
// sent again by itself: its batch waits for Resume.
export const timesPreempted = n => `preempted by other work ${count(n)} ${n === 1 ? 'time' : 'times'}`;

// What Slurm says about a job, in words.
const SLURM_WORDS = {
  PENDING: 'queued', REQUEUED: 'queued again', RUNNING: 'running', CONFIGURING: 'starting', COMPLETING: 'ending', COMPLETED: 'ended well',
  PREEMPTED: 'preempted by other work', NODE_FAIL: 'stopped: its node failed', CANCELLED: 'cancelled', FAILED: 'failed', TIMEOUT: 'stopped: out of time',
  OUT_OF_MEMORY: 'stopped: out of memory', WAITING: 'not sent yet', SUBMIT_FAILED: 'not sent', BOOT_FAIL: 'stopped: its node did not start', NOT_SENT: 'not sent', REFUSED: 'refused', UNKNOWN: 'not known'
};
export const slurmWord = state => SLURM_WORDS[String(state || '').split(/[\s+]/)[0].toUpperCase()] || String(state || '').toLowerCase();

// The Slurm jobs of a run: every one Slurm has for it counts, whoever sent it.
export function jobsLine(run) {
  const j = run.jobs;
  const lost = j.preempted ? `, ${timesPreempted(j.preempted)}` : '';
  if (!isGoing(run)) return run.state === 'interrupted' && j.preempted ? `SLURM jobs: none running or queued${lost}` : '';
  const unsent = j.waiting ? `, ${count(j.waiting)} still to send` : '';
  const hand = j.byHand ? `, ${count(j.byHand)} of them sent by hand` : '';
  const each = j.perJob ? ` (each job does ${j.perJob === 1 ? '1 protein' : `about ${count(j.perJob)} proteins`})` : '';
  return `SLURM jobs: ${count(j.running)} running, ${count(j.queued)} queued${unsent}${hand}${each}${lost}`;
}

export function progressText(run) {
  if (run.state === 'stopping') return `Stopping: ${count(run.jobs.running)} still running, they will finish. ${proteinsLine(run)}`;
  const jobs = jobsLine(run);
  return `Features ${STATE_WORDS[run.state] || run.state}. ${proteinsLine(run)}${jobs ? ` · ${jobs}` : ''}`;
}

// A time to the minute: "2 h 14 min".
export function hoursMinutes(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return 'less than 1 min';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  if (days > 0) return `${days} d ${hours} h`;
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

// "(1,300 residues: about 52 min, from 30 done between 1,100 and 1,500 residues)"
function lengthNote(byLength) {
  if (!byLength || byLength.length === 0) return '';
  return ` (${byLength.map(b => `${count(b.length)} residues: about ${duration(b.seconds)}${b.from ? `, from ${count(b.from)} done between ${count(b.low)} and ${count(b.high)} residues` : ''}`).join('; ')})`;
}

// What an estimated end rests on, and says when it is still the first guess.
export function estimateNote(e) {
  const later = `This run's own times are used once ${count(e.needed)} proteins are done (${count(e.measured)} so far).`;
  const basis = {
    run: `From the times of the ${count(e.measured)} proteins searched in this run: a protein is timed from the done ones nearest its length${lengthNote(e.byLength)}.`,
    earlier: `Still the initial estimate, from searches measured here before (about ${duration(e.perProtein)} per protein). ${later}`,
    guess: `Still the initial guess (${duration(e.perProtein)} per protein, nothing measured yet). ${later}`
  }[e.basis];
  return `${basis} Assumes ${count(e.atOnce)} ${e.atOnce === 1 ? 'job runs' : 'jobs run'} at once.`;
}

// About how long, in the two largest units.
export function duration(seconds) {
  if (seconds === null || seconds === undefined) return '';
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${Math.round(seconds / 360) / 10} hours`;
  return `${Math.round(seconds / 8640) / 10} days`;
}
