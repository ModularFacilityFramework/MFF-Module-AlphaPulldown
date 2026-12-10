// Precomputing the features of a whole proteome: which proteins, how they are
// cut into Slurm jobs, where a run stands, its statistics, its estimate and
// its log. Pure functions - no database, no disk, no Slurm.
const plan = require('./msaPlan');
const { formatDateTime } = require('./dates');

const MAX_JOBS = 200;
const SMALL_RUN = 40;
const MIN_BATCH = 10;
const MAX_JOB_SECONDS = 7 * 86400;
// A run keeps at most this many jobs waiting in the queue; the rest are sent as
// those start. Without it a run of hundreds of jobs fills the queue and every
// other run's jobs (and its retries) wait behind all of them.
const QUEUE_WINDOW = 25;
// A protein whose search failed is tried again with twice the memory, and again
// with four times, never more.
const MAX_MEMORY_FACTOR = 4;
// Until this site has measured its own: labelled as a rough guess on screen.
const GUESS_SECONDS = 15 * 60;
const GUESS_BYTES = 2 * 1024 * 1024;
// the same for redoing the templates of one protein
const GUESS_TEMPLATE_SECONDS = 60;
// A run's own times are used once this many of its proteins are done, and a
// length band's own once it has this many.
const ENOUGH_PROTEINS = 10;
const ENOUGH_IN_BAND = 3;
const RUNNING_STATES = ['CONFIGURING', 'RUNNING', 'COMPLETING'];
// in the queue; REQUEUED: put back there after other work took its place
const WAITING_AGAIN = ['PENDING', 'REQUEUED'];
const BANDS = [[0, 250], [250, 500], [500, 1000], [1000, 2000], [2000, null]];
const NAME = /^[A-Za-z0-9][\w.-]{0,119}$/;

// The proteins a run covers. entries: [{ accession, length, sequence,
// reviewed }]. A timing test takes `sample` of them spread over the lengths.
function chooseProteins(entries, { scope, sample }) {
  const wanted = entries
    .filter(e => NAME.test(e.accession) && (scope !== 'reviewed' || e.reviewed))
    .map(e => ({ name: e.accession, length: e.length, sequence: e.sequence }));
  if (!sample || wanted.length <= sample) return wanted;
  const byLength = wanted.slice().sort((a, b) => a.length - b.length || a.name.localeCompare(b.name));
  return Array.from({ length: sample }, (_, i) => byLength[Math.floor(((i + 0.5) * byLength.length) / sample)]);
}

// A few proteins get a job each; many are shared out so there are never more
// than MAX_JOBS jobs. Neighbours in the list go to different jobs.
function batches(proteins) {
  if (proteins.length === 0) return [];
  const size = proteins.length <= SMALL_RUN ? 1 : Math.max(MIN_BATCH, Math.ceil(proteins.length / MAX_JOBS));
  const out = Array.from({ length: Math.ceil(proteins.length / size) }, () => []);
  proteins.forEach((p, i) => out[i % out.length].push(p));
  return out;
}

// One protein at a time in each job, so the scheduler fills whatever cores
// are free with as many jobs as fit.
function batchResources(settings, count) {
  const perProtein = plan.parseSlurmTime(settings.msa_time);
  const seconds = Math.max(perProtein, Math.min(perProtein * count, MAX_JOB_SECONDS));
  const memMB = plan.parseMemMB(settings.msa_mem);
  return { parallel: 1, rounds: count, cpus: settings.msa_cpus_per_task, memMB, mem: `${memMB}M`, timeSeconds: seconds, time: plan.formatSlurmTime(seconds) };
}

const isLive = job => job.state === 'WAITING' || (!!job.slurm_job_id && !plan.isTerminalState(job.state));

// The run's Slurm jobs: how many run, are queued or are still to be sent, and
// about how many proteins each of the live ones holds.
function jobCounts(jobs) {
  const live = jobs.filter(isLive);
  const proteins = live.reduce((n, job) => n + JSON.parse(job.names_json || '[]').length, 0);
  return {
    total: jobs.length,
    waiting: jobs.filter(j => j.state === 'WAITING').length,
    running: live.filter(j => RUNNING_STATES.includes(j.state)).length,
    queued: live.filter(j => WAITING_AGAIN.includes(j.state)).length,
    requeued: jobs.reduce((n, j) => n + (Number(j.requeues) || 0), 0),
    perJob: live.length ? Math.round(proteins / live.length) : 0
  };
}

// How many more of a run's waiting jobs may be sent now: the window less the
// jobs it already has in the queue (not started yet).
function queueRoom(jobs, window = QUEUE_WINDOW) {
  return Math.max(0, window - jobs.filter(j => WAITING_AGAIN.includes(j.state)).length);
}

// What the run is doing: 'running', 'stopping', 'stopped', 'finished' or
// 'interrupted' (nothing is going on and proteins are left).
function runState(run, jobs, counts, submitting) {
  // a job not sent yet is sent as the queue has room (it is not lost when the backend restarts)
  const live = jobs.some(j => (j.state === 'WAITING' ? (submitting || run.status !== 'stopped') : isLive(j)));
  if (run.status === 'stopped') return live ? 'stopping' : 'stopped';
  if (live) return 'running';
  return counts.left === 0 && counts.failed === 0 ? 'finished' : 'interrupted';
}

// A run whose jobs were all turned down: nothing was ever started, so it is not
// shown. (A stopped one is somebody's own doing, and is.)
function neverStarted(run, jobs, results, submitting) {
  return run.status !== 'stopped' && !submitting && jobs.length > 0 && results.length === 0
    && jobs.every(j => !j.slurm_job_id && (j.state === 'REFUSED' || j.state === 'NOT_SENT'));
}

// A protein is searched again by itself this many times; after that it is
// listed with its reason and left to somebody to look at (Resume still tries).
const MAX_PROTEIN_ATTEMPTS = 3;
// Automatic restarts in a row that brought not one more feature before they stop.
const MAX_IDLE_RESTARTS = 3;

// How often each protein's search failed (it ended with an error or ran out of memory).
function failedAttempts(results) {
  const out = new Map();
  results.forEach(r => {
    if (r.status === 'failed' || r.status === 'oom') out.set(r.name, (out.get(r.name) || 0) + 1);
  });
  return out;
}

// results: rows { name, status, ... } oldest first. done: Set of names with a
// feature file. Each protein of `names` counts once.
function counts(names, done, results, liveJobIds) {
  const latest = new Map();
  results.forEach(r => latest.set(r.name, r));
  const tries = failedAttempts(results);
  const out = { total: names.length, done: 0, running: 0, failed: 0, left: 0 };
  const failed = [];
  names.forEach(name => {
    const r = latest.get(name);
    if (done.has(name)) out.done += 1;
    else if (r && r.status === 'running' && liveJobIds.has(Number(r.job_id))) out.running += 1;
    else if (r && (r.status === 'failed' || r.status === 'oom')) {
      out.failed += 1;
      failed.push({ name, length: r.length, status: r.status, exit: r.exit_code, error: r.error, attempts: tries.get(name) || 1, gaveUp: (tries.get(name) || 1) >= MAX_PROTEIN_ATTEMPTS });
    } else out.left += 1;
  });
  return { counts: out, failed };
}

// Whether a run that has stopped on its own (every job over, proteins left)
// is started again by itself, and with which proteins: the ones without
// features that have not failed MAX_PROTEIN_ATTEMPTS times. It stops trying
// when MAX_IDLE_RESTARTS restarts in a row (the run's log, newest first, as
// rows { action, detail } with \"done N\" in the detail) produced no new feature. A run
// somebody stopped is never started.
function autoResume({ runStatus, state, proteins, done, results, events }) {
  if (runStatus === 'stopped' || state !== 'interrupted') return { resume: false, names: [], reason: '' };
  const tries = failedAttempts(results);
  const names = proteins.filter(p => !done.has(p.name) && (tries.get(p.name) || 0) < MAX_PROTEIN_ATTEMPTS);
  if (names.length === 0) return { resume: false, names: [], reason: 'Only proteins that failed repeatedly are left.' };
  let idle = 0;
  for (const e of events) {
    if (e.action !== 'auto-resumed') break;
    const was = /done (\d+)/.exec(e.detail || '');
    if (!was || Number(was[1]) !== done.size) break;
    idle += 1;
  }
  if (idle >= MAX_IDLE_RESTARTS) return { resume: false, names: [], reason: `Restarted by itself ${MAX_IDLE_RESTARTS} times without a new feature; waiting for somebody to look.` };
  return { resume: true, names, reason: '' };
}

// The memory a protein's search gets: the site's setting, doubled for each
// earlier failure up to MAX_MEMORY_FACTOR times (a search that failed at the
// memory limit is not sent back to the same one).
function memoryFor(baseMB, failures) {
  return Math.round(baseMB * Math.min(2 ** Math.max(0, failures), MAX_MEMORY_FACTOR));
}

// proteins cut by how often their search has failed: [{ failures, proteins }]
// fewest failures first, so each group's jobs ask for one amount of memory.
function memoryGroups(proteins, results) {
  const tries = failedAttempts(results);
  const groups = new Map();
  for (const p of proteins) {
    const failures = Math.min(tries.get(p.name) || 0, Math.log2(MAX_MEMORY_FACTOR));
    if (!groups.has(failures)) groups.set(failures, []);
    groups.get(failures).push(p);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([failures, list]) => ({ failures, proteins: list }));
}

// The proteins of a run that is still going whose last search failed, that
// have tries left and that no job sent since is going to search again: they
// are sent now, not when the whole run has ended. jobs: the run's rows
// ({ id, state, slurm_job_id, names_json }); results: oldest first.
function retryNow({ proteins, done, results, jobs }) {
  const latest = new Map();
  results.forEach(r => latest.set(r.name, r));
  const tries = failedAttempts(results);
  const live = jobs.filter(isLive);
  return proteins.filter(p => {
    const r = latest.get(p.name);
    if (done.has(p.name) || !r || (r.status !== 'failed' && r.status !== 'oom')) return false;
    if ((tries.get(p.name) || 0) >= MAX_PROTEIN_ATTEMPTS) return false;
    return !live.some(j => Number(j.id) > Number(r.job_id) && JSON.parse(j.names_json || '[]').includes(p.name));
  });
}

function median(sorted) {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function spread(rows) {
  const seconds = rows.map(r => r.seconds).sort((a, b) => a - b);
  return {
    proteins: seconds.length,
    average: seconds.length ? Math.round(seconds.reduce((n, s) => n + s, 0) / seconds.length) : null,
    median: median(seconds),
    slowest: seconds.length ? seconds[seconds.length - 1] : null
  };
}

const bandOf = length => BANDS.findIndex(([from, to]) => length >= from && (to === null || length < to));
const bandLabel = ([from, to]) => (to === null ? `${from} residues or more` : `${from} to ${to - 1} residues`);

// Times of the proteins searched so far (not the skipped ones) and CPU-hours
// of every attempt.
function stats(results, cpusByJob) {
  const ok = results.filter(r => r.status === 'ok');
  const all = spread(ok);
  const bands = BANDS.map((band, i) => ({ label: bandLabel(band), ...spread(ok.filter(r => bandOf(r.length) === i)) }));
  const cpuHours = results.reduce((n, r) => n + r.seconds * (cpusByJob.get(Number(r.job_id)) || 0), 0) / 3600;
  return { ...all, bands: bands.filter(b => b.proteins > 0), cpuHours: Math.round(cpuHours * 10) / 10 };
}

// How long a protein of a length should take: the median of this run's own
// searches in that length band (of the nearest band that has a few, else), once
// enough proteins are done. Until then `earlier`, the seconds per protein of
// earlier runs here, or the guess.
function expectedTimes(results, earlier, guess = GUESS_SECONDS) {
  const ok = results.filter(r => r.status === 'ok');
  if (ok.length < ENOUGH_PROTEINS) {
    const seconds = earlier || guess;
    return { basis: earlier ? 'earlier' : 'guess', measured: ok.length, needed: ENOUGH_PROTEINS, perProtein: seconds, secondsFor: () => seconds };
  }
  const overall = spread(ok).median;
  const medians = BANDS.map((band, i) => {
    const found = spread(ok.filter(r => bandOf(r.length) === i));
    return found.proteins >= ENOUGH_IN_BAND ? found.median : null;
  });
  const secondsFor = length => {
    const at = bandOf(length);
    for (let away = 0; away < BANDS.length; away += 1) {
      const near = [medians[at - away], medians[at + away]].find(m => m !== null && m !== undefined);
      if (near !== undefined) return near;
    }
    return overall;
  };
  return { basis: 'run', measured: ok.length, needed: ENOUGH_PROTEINS, perProtein: overall, secondsFor };
}

// What each live job still has to search. names: its proteins less those with
// features or an answer from it; spent: seconds on the one it is searching.
// now: milliseconds.
function openWork(jobs, done, results, lengths, now) {
  const answers = new Map(results.map(r => [`${r.job_id}/${r.name}`, r]));
  return jobs.filter(isLive).map(job => ({
    running: RUNNING_STATES.includes(job.state),
    proteins: JSON.parse(job.names_json || '[]').filter(name => lengths.has(name) && !done.has(name)).flatMap(name => {
      const r = answers.get(`${job.id}/${name}`);
      // a protein that was cut off is searched again from the start
      if (r && !['running', 'requeued'].includes(r.status)) return [];
      const spent = r && r.status === 'running' && r.started_at ? Math.max(0, (now - new Date(r.started_at).getTime()) / 1000) : 0;
      return [{ length: lengths.get(name), spent }];
    })
  }));
}

// Seconds until the last job ends. Each job searches its proteins one after
// another and `atOnce` jobs run at a time, a queued one starting when another
// ends. A protein that has taken longer than expected counts a tenth more.
function timeLeft(work, atOnce, secondsFor) {
  const need = job => job.proteins.reduce((n, p) => {
    const expected = secondsFor(p.length);
    return n + (p.spent ? Math.max(expected - p.spent, expected / 10) : expected);
  }, 0);
  const running = work.filter(j => j.running);
  const slots = new Array(Math.max(1, atOnce, running.length)).fill(0);
  running.forEach((job, i) => { slots[i] = need(job); });
  work.filter(j => !j.running).forEach(job => {
    const first = slots.indexOf(Math.min(...slots));
    slots[first] += need(job);
  });
  return Math.round(Math.max(...slots));
}

// How many of the run's jobs run at a time: as many as run now. Before any
// does, as many as the free CPUs hold (all of them when that is not known).
function jobsAtOnce(work, cpus, cpusFree) {
  const running = work.filter(j => j.running).length;
  if (running > 0) return running;
  return Math.max(1, Math.min(work.length, cpusFree === null ? work.length : Math.floor(cpusFree / Math.max(1, cpus))));
}

// Before a start. measured: the speed database's estimate (or null); bytes:
// the average size of the set's entries so far (or null).
function estimate({ toDo, jobs, cpus, measured, bytes, cpusFree }) {
  const secondsPerProtein = measured || GUESS_SECONDS;
  const bytesPerProtein = bytes || GUESS_BYTES;
  const atOnce = Math.max(1, Math.min(jobs, cpusFree === null ? jobs : Math.floor(cpusFree / cpus)));
  return {
    secondsPerProtein,
    timeBasis: measured ? 'measured' : 'guess',
    cpuHours: Math.round((toDo * secondsPerProtein * cpus) / 3600),
    atOnce,
    wallSeconds: toDo === 0 ? 0 : Math.round((secondsPerProtein * Math.ceil(toDo / atOnce))),
    bytes: toDo * bytesPerProtein,
    sizeBasis: bytes ? 'measured' : 'guess'
  };
}

// A cell no spreadsheet will take for a formula.
function cell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// The run's log: what people did, then every protein of every attempt.
function logCsv({ events, results, jobs, who, showNodes }) {
  const slurmIds = new Map(jobs.map(j => [Number(j.id), j.slurm_job_id || '']));
  const owners = new Map(jobs.map(j => [Number(j.id), Number(j.user_id)]));
  const rows = [['Time', 'Event', 'By', 'Detail', 'Protein', 'Length', 'Job id', 'Node', 'Start', 'End', 'Seconds', 'Result', 'Error']];
  events.forEach(e => rows.push([formatDateTime(e.created_at), e.action, who(e.user_id), e.detail]));
  results.forEach(r => rows.push([
    formatDateTime(r.started_at), 'protein', who(owners.get(Number(r.job_id))), '', r.name, r.length,
    slurmIds.get(Number(r.job_id)), showNodes(owners.get(Number(r.job_id))) ? r.node : '',
    formatDateTime(r.started_at), formatDateTime(r.ended_at), r.seconds, r.status, r.error
  ]));
  return `﻿${rows.map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

module.exports = {
  MAX_JOBS, QUEUE_WINDOW, MAX_MEMORY_FACTOR, MAX_PROTEIN_ATTEMPTS, MAX_IDLE_RESTARTS, GUESS_SECONDS, GUESS_BYTES, NAME, WAITING_AGAIN,
  chooseProteins, batches, batchResources, queueRoom, memoryFor, memoryGroups, retryNow, isLive, jobCounts, runState, neverStarted, counts, autoResume, failedAttempts, stats, expectedTimes, GUESS_TEMPLATE_SECONDS, openWork, timeLeft, jobsAtOnce, estimate, logCsv
};
