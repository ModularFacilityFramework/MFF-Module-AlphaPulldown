// Precomputing the features of a whole proteome: which proteins, how they are
// cut into Slurm jobs, where a run stands, its statistics, its estimate and
// its log. Pure functions - no database, no disk, no Slurm.
const plan = require('./msaPlan');
const { formatDateTime } = require('./dates');

const MAX_JOBS = 200;
const SMALL_RUN = 40;
const MIN_BATCH = 10;
const MAX_JOB_SECONDS = 7 * 86400;
// Until this site has measured its own: labelled as a rough guess on screen.
const GUESS_SECONDS = 15 * 60;
const GUESS_BYTES = 2 * 1024 * 1024;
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
    running: live.filter(j => ['CONFIGURING', 'RUNNING', 'COMPLETING'].includes(j.state)).length,
    queued: live.filter(j => j.state === 'PENDING').length,
    perJob: live.length ? Math.round(proteins / live.length) : 0
  };
}

// What the run is doing: 'running', 'stopping', 'stopped', 'finished' or
// 'interrupted' (nothing is going on and proteins are left).
function runState(run, jobs, counts, submitting) {
  const live = jobs.some(j => (j.state === 'WAITING' ? submitting : isLive(j)));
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
function counts(names, done, results, liveJobIds) {
  const latest = new Map();
  results.forEach(r => latest.set(r.name, r));
  const out = { total: names.length, done: 0, running: 0, failed: 0, left: 0 };
  const failed = [];
  names.forEach(name => {
    const r = latest.get(name);
    if (done.has(name)) out.done += 1;
    else if (r && r.status === 'running' && liveJobIds.has(Number(r.job_id))) out.running += 1;
    else if (r && (r.status === 'failed' || r.status === 'oom')) {
      out.failed += 1;
      failed.push({ name, length: r.length, status: r.status, exit: r.exit_code, error: r.error });
    } else out.left += 1;
  });
  return { counts: out, failed };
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

// Times of the proteins searched so far (not the skipped ones), CPU-hours of
// every attempt, and the time the rest should take at this speed. remaining:
// [length] of the proteins not yet done; slots: how many are searched at once.
function stats(results, cpusByJob, remaining, slots) {
  const ok = results.filter(r => r.status === 'ok');
  const all = spread(ok);
  const bands = BANDS.map((band, i) => ({ label: bandLabel(band), ...spread(ok.filter(r => bandOf(r.length) === i)) }));
  const cpuHours = results.reduce((n, r) => n + r.seconds * (cpusByJob.get(Number(r.job_id)) || 0), 0) / 3600;
  let leftSeconds = null;
  if (all.average !== null) {
    const work = remaining.reduce((n, length) => n + (bands[bandOf(length)].average || all.average), 0);
    leftSeconds = Math.round(work / Math.max(1, slots));
  }
  return { ...all, bands: bands.filter(b => b.proteins > 0), cpuHours: Math.round(cpuHours * 10) / 10, leftSeconds };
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
  MAX_JOBS, GUESS_SECONDS, GUESS_BYTES, NAME,
  chooseProteins, batches, batchResources, isLive, jobCounts, runState, neverStarted, counts, stats, estimate, logCsv
};
