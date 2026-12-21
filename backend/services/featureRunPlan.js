// Precomputing the features of a whole proteome: which proteins, how they are
// cut into Slurm jobs, where a run stands, its statistics, its estimate and
// its log. Pure functions - no database, no disk, no Slurm.
const plan = require('./msaPlan');
const { formatDateTime } = require('./dates');

const MAX_JOBS = 200;
const SMALL_RUN = 40;
const MIN_BATCH = 10;
const MAX_JOB_SECONDS = 7 * 86400;
// A run has at most this many jobs in Slurm at once (waiting or running); the
// rest are sent as those end. Each protein is a job of its own, so without it a
// proteome would put thousands of jobs in the queue.
const QUEUE_WINDOW = 200;
// Until this site has measured its own: labelled as a rough guess on screen.
const GUESS_SECONDS = 15 * 60;
const GUESS_BYTES = 2 * 1024 * 1024;
// the same for redoing the templates of one protein
const GUESS_TEMPLATE_SECONDS = 60;
// A run's own times are used once this many of its proteins are done. A
// protein of a length is timed from the done proteins nearest that length: this
// many of them at most.
const ENOUGH_PROTEINS = 10;
const NEAREST = 30;
const RUNNING_STATES = ['CONFIGURING', 'RUNNING', 'COMPLETING'];
// Slurm took the job off the cluster for other work (or the node failed)
const PREEMPTED_STATES = ['PREEMPTED', 'NODE_FAIL'];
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
// than MAX_JOBS jobs (a job never holds proteins of two memory steps, so a few
// more at most). The shortest proteins are in the first jobs, the longest in
// the last, and each job's proteins are in the same order: the jobs are made
// and sent in that order, so the short ones are searched first.
function batches(proteins, { each = false } = {}) {
  if (proteins.length === 0) return [];
  // each: a job for every protein (what the precompute does: nothing is lost but the one protein a stop cuts off)
  const size = each || proteins.length <= SMALL_RUN ? 1 : Math.max(MIN_BATCH, Math.ceil(proteins.length / MAX_JOBS));
  const sorted = proteins.slice().sort((a, b) => a.length - b.length || String(a.name).localeCompare(String(b.name)));
  const out = [];
  let from = 0;
  for (let i = 1; i <= sorted.length; i += 1) {
    if (i < sorted.length && plan.memoryStep(sorted[i].length) === plan.memoryStep(sorted[from].length)) continue;
    for (let at = from; at < i; at += size) out.push(sorted.slice(at, Math.min(at + size, i)));
    from = i;
  }
  return out;
}

// One protein at a time in each job, so the scheduler fills whatever cores
// are free with as many jobs as fit. The memory is for the longest protein of
// the job (the Setup value for a short one): `longest` residues, 0 when the
// job does not search (templates only).
function batchResources(settings, count, longest = 0) {
  const perProtein = plan.parseSlurmTime(settings.msa_time);
  const seconds = Math.max(perProtein, Math.min(perProtein * count, MAX_JOB_SECONDS));
  const memMB = plan.memoryMBFor(settings.msa_mem, longest);
  return { parallel: 1, rounds: count, cpus: settings.msa_cpus_per_task, memMB, mem: `${memMB}M`, timeSeconds: seconds, time: plan.formatSlurmTime(seconds) };
}

const isLive = job => job.state === 'WAITING' || (!!job.slurm_job_id && !plan.isTerminalState(job.state));

// The word of a Slurm state ("CANCELLED by 12" is CANCELLED).
const stateWord = state => String(state || '').trim().split(/[\s+]/)[0].toUpperCase();

// The run's Slurm jobs: how many run, are queued or are still to be sent, and
// about how many proteins each of the live ones holds. attempts: every Slurm
// job that worked on a batch (the module's or a person's); unassigned: jobs of
// the run that Slurm has and no batch is tied to yet ({ jobId, state }).
function jobCounts(jobs, { attempts = [], unassigned = [] } = {}) {
  const live = jobs.filter(isLive);
  const proteins = live.reduce((n, job) => n + JSON.parse(job.names_json || '[]').length, 0);
  const lone = state => unassigned.filter(u => (state === 'running' ? RUNNING_STATES : WAITING_AGAIN).includes(stateWord(u.state))).length;
  const preempted = attempts.filter(a => PREEMPTED_STATES.includes(stateWord(a.state)));
  return {
    total: jobs.length,
    waiting: jobs.filter(j => j.state === 'WAITING').length,
    running: live.filter(j => RUNNING_STATES.includes(j.state)).length + lone('running'),
    queued: live.filter(j => WAITING_AGAIN.includes(j.state)).length + lone('queued'),
    // of the live ones, those no batch is tied to yet
    unassigned: unassigned.length,
    // jobs a person sent by hand that are still in Slurm
    byHand: new Set([...attempts.filter(a => !Number(a.by_module) && !plan.isTerminalState(a.state)).map(a => String(a.slurm_job_id)), ...unassigned.map(u => String(u.jobId))]).size,
    // jobs Slurm stopped for other work
    preempted: preempted.length,
    lastPreemptedAt: preempted.reduce((last, a) => (a.ended_at && (!last || new Date(a.ended_at) > new Date(last)) ? a.ended_at : last), null),
    lostSeconds: attempts.reduce((n, a) => n + (Number(a.lost_seconds) || 0), 0),
    // what earlier versions recorded when Slurm put a job back in the queue
    requeued: jobs.reduce((n, j) => n + (Number(j.requeues) || 0), 0),
    perJob: live.length ? Math.round(proteins / live.length) : 0
  };
}

// How many more of a run's waiting jobs may be sent now: the window less the
// jobs it already has in Slurm, waiting there or running.
function queueRoom(jobs, window = QUEUE_WINDOW) {
  return Math.max(0, window - jobs.filter(j => WAITING_AGAIN.includes(j.state) || RUNNING_STATES.includes(j.state)).length);
}

// What the run is doing: 'running', 'stopping', 'stopped', 'finished' or
// 'interrupted' (nothing is going on and proteins are left).
function runState(run, jobs, counts, submitting, elsewhere = 0) {
  // a job not sent yet is sent as the queue has room (it is not lost when the backend restarts)
  const live = elsewhere > 0 || jobs.some(j => (j.state === 'WAITING' ? (submitting || run.status !== 'stopped') : isLive(j)));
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

// results: rows { name, status, ... } oldest first. done: Set of names with a
// feature file. Each protein of `names` counts once.
// retries: the run's further tries ({ job_id, name }). A failed protein whose
// try is still to come or going on is not counted as failed yet.
function counts(names, done, results, liveJobIds, retries = []) {
  const latest = new Map();
  results.forEach(r => latest.set(r.name, r));
  const tries = new Set(retries.map(t => `${t.job_id}/${t.name}`));
  const waiting = new Set(retries.filter(t => liveJobIds.has(Number(t.job_id))).map(t => t.name));
  const out = { total: names.length, done: 0, running: 0, failed: 0, left: 0 };
  const failed = [];
  let retrying = 0;
  names.forEach(name => {
    const r = latest.get(name);
    if (done.has(name)) out.done += 1;
    else if (r && r.status === 'running' && liveJobIds.has(Number(r.job_id))) out.running += 1;
    else if (r && (r.status === 'failed' || r.status === 'oom') && !waiting.has(name)) {
      out.failed += 1;
      failed.push({ name, length: r.length, status: r.status, exit: r.exit_code, error: r.error, jobId: Number(r.job_id), node: r.node || '', triedAgain: tries.has(`${r.job_id}/${name}`) });
    } else {
      out.left += 1;
      if (waiting.has(name)) retrying += 1;
    }
  });
  return { counts: out, failed, retrying };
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

// How long a protein of a length should take: the middle time of the done
// proteins of this run nearest that length (the NEAREST closest, fewer in a
// small run), once enough proteins are done. Until then `earlier`, the seconds
// per protein of earlier runs here, or the guess. forLength(length) says how
// long, and from how many done proteins of which lengths.
function expectedTimes(results, earlier, guess = GUESS_SECONDS) {
  const ok = results.filter(r => r.status === 'ok' && r.length > 0);
  if (ok.length < ENOUGH_PROTEINS) {
    const seconds = earlier || guess;
    return {
      basis: earlier ? 'earlier' : 'guess', measured: ok.length, needed: ENOUGH_PROTEINS, perProtein: seconds,
      secondsFor: () => seconds, forLength: () => ({ seconds, from: 0, low: 0, high: 0 })
    };
  }
  const k = Math.min(NEAREST, Math.max(5, Math.ceil(ok.length / 10)));
  const forLength = length => {
    const near = ok.slice().sort((a, b) => Math.abs(a.length - length) - Math.abs(b.length - length) || a.length - b.length).slice(0, k);
    const lengths = near.map(r => r.length);
    return { seconds: median(near.map(r => r.seconds).sort((a, b) => a - b)), from: near.length, low: Math.min(...lengths), high: Math.max(...lengths) };
  };
  return { basis: 'run', measured: ok.length, needed: ENOUGH_PROTEINS, perProtein: spread(ok).median, secondsFor: length => forLength(length).seconds, forLength };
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

// The batches that still have proteins to search and where each stands in
// Slurm, whoever sent the Slurm job it is in. attempts: the rows of every Slurm
// job that worked on a batch; lengths: name -> residues; forLength: seconds a
// protein of a length takes ({ seconds }). Running ones first, then the queued,
// then those no job is working on.
function openBatches({ jobs, attempts, done, results, lengths, forLength }) {
  const rank = job => (RUNNING_STATES.includes(job.state) ? 0 : isLive(job) ? 1 : 2);
  return jobs.flatMap(job => {
    const left = JSON.parse(job.names_json || '[]').filter(name => lengths.has(name) && !done.has(name));
    if (left.length === 0) return [];
    const mine = attempts.filter(a => Number(a.job_id) === Number(job.id));
    const current = results.filter(r => Number(r.job_id) === Number(job.id) && r.status === 'running' && isLive(job)).pop();
    const longest = Math.max(...left.map(name => lengths.get(name)));
    const lost = mine.filter(a => PREEMPTED_STATES.includes(stateWord(a.state)));
    const slurmId = job.slurm_job_id ? String(job.slurm_job_id) : '';
    const sending = mine.find(a => String(a.slurm_job_id) === slurmId);
    return [{
      id: Number(job.id),
      state: job.state,
      slurmJobId: slurmId,
      byHand: !!sending && !Number(sending.by_module),
      partition: sending ? sending.partition_name : '',
      node: sending ? sending.node : '',
      startedAt: sending ? sending.started_at : null,
      left: left.length,
      longest,
      expectedSeconds: forLength(longest).seconds,
      current: current ? { name: current.name, length: current.length, startedAt: current.started_at } : null,
      preempted: lost.length,
      lostSeconds: mine.reduce((n, a) => n + (Number(a.lost_seconds) || 0), 0),
      lastPreemptedAt: lost.reduce((last, a) => (a.ended_at && (!last || new Date(a.ended_at) > new Date(last)) ? a.ended_at : last), null),
      jobsTried: mine.length || (slurmId ? 1 : 0),
      rank: rank(job)
    }];
  }).sort((a, b) => a.rank - b.rank || b.longest - a.longest || a.id - b.id).map(({ rank, ...rest }) => rest);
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

// Proteins a run finishes in an hour, from the times its jobs recorded
// (timings.tsv, read into the results). While it goes: what ended in the last
// hour, over the time it has really been at work (an hour at most). Otherwise
// all of it over the span from its first start to its last end. null when too
// little is known: fewer than two searches done, or less than two minutes.
function rateOf(results, now, going) {
  const ok = results.filter(r => r.status === 'ok' && r.started_at && r.ended_at)
    .map(r => ({ start: new Date(r.started_at).getTime(), end: new Date(r.ended_at).getTime() }))
    .filter(r => Number.isFinite(r.start) && Number.isFinite(r.end));
  if (ok.length < 2) return null;
  const first = Math.min(...ok.map(r => r.start));
  const HOUR = 3600 * 1000;
  let span;
  let done;
  if (going) {
    span = Math.min(HOUR, now - first);
    done = ok.filter(r => r.end >= now - span).length;
  } else {
    span = Math.max(...ok.map(r => r.end)) - first;
    done = ok.length;
  }
  if (!(span >= 120 * 1000)) return null;
  return done / (span / HOUR);
}

module.exports = {
  rateOf, MAX_JOBS, QUEUE_WINDOW, GUESS_SECONDS, GUESS_BYTES, NAME, WAITING_AGAIN,
  chooseProteins, batches, batchResources, queueRoom, isLive, jobCounts, runState, neverStarted, counts, stats, expectedTimes, GUESS_TEMPLATE_SECONDS, openWork, openBatches, stateWord, PREEMPTED_STATES, RUNNING_STATES, timeLeft, jobsAtOnce, estimate, logCsv
};
