// This module's part of MFF's daily report: how the precompute of features (the
// MSA search of whole proteomes) went on the day that ended. Core asks for it
// just after midnight and gives 60 seconds, so it reads only what the database
// already holds (results are written there every minute while a run goes) and
// never the disc, Slurm or the proteome files.
const plan = require('./featureRunPlan');
const dates = require('./dates');

const DAYS = 14;
// the days the speed is taken from, and the least that tells anything
const RATE_DAYS = 7;
const RATE_AT_LEAST_PROTEINS = 20;
const RATE_AT_LEAST_DAYS = 2;
// a batch that Slurm ended for a reason of its own: needs somebody. Taken off
// the cluster for other work (PREEMPTED, NODE_FAIL) is not a failure: the batch
// goes back in the queue by itself. Cancelled is somebody's own doing.
const FAILED_WORDS = ['FAILED', 'TIMEOUT', 'OUT_OF_MEMORY', 'BOOT_FAIL', 'DEADLINE'];
const DONE = ['ok', 'skipped'];
const MAX_NEEDS = 5;
const PAGE = '/dashboard?tab=alphapulldown';

const two = n => String(n).padStart(2, '0');
const count = n => Number(n).toLocaleString('en-GB');
const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`;

// 'YYYY-MM-DD' plus whole days, with no time zone in the way
function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const moved = new Date(Date.UTC(y, m - 1, d + n));
  return `${moved.getUTCFullYear()}-${two(moved.getUTCMonth() + 1)}-${two(moved.getUTCDate())}`;
}

const labelsEndingAt = (day, n = DAYS) => Array.from({ length: n }, (_, i) => addDays(day, i - (n - 1)));

// The moments (local midnight) at which each of the labelled days ends: the
// last one is `to`.
function dayEnds(to, n = DAYS) {
  return Array.from({ length: n }, (_, i) => {
    const at = new Date(to);
    at.setDate(at.getDate() - (n - 1 - i));
    return at;
  });
}

// How long the rest takes, from the real speed of the last days: null when
// there is too little to tell.
function timeLeft(totals, left) {
  if (!(left > 0)) return null;
  const last = totals.slice(-RATE_DAYS);
  const before = totals.length > RATE_DAYS ? totals[totals.length - RATE_DAYS - 1] : last[0];
  const gained = last.map((t, i) => t - (i === 0 ? before : last[i - 1]));
  const first = gained.findIndex(g => g > 0);
  if (first < 0) return null;
  const days = gained.length - first;
  const done = gained.slice(first).reduce((n, g) => n + g, 0);
  if (days < RATE_AT_LEAST_DAYS || done < RATE_AT_LEAST_PROTEINS) return null;
  return { days: left / (done / days), basis: days };
}

function wordsForDays(days) {
  if (days < 1) return 'less than a day';
  if (days <= 14) return `about ${plural(Math.round(days), 'day', 'days')}`;
  return `about ${plural(Math.round(days / 7), 'week', 'weeks')}`;
}

// What to say from the figures gathered (see gather). Pure.
function compose(data, day) {
  const runs = data.runs;
  if (runs.length === 0) return null;
  const labels = labelsEndingAt(day, data.points);
  const sum = key => runs.reduce((n, r) => n + r[key], 0);
  const totals = labels.map((_, i) => runs.reduce((n, r) => n + r.series[i], 0));
  const total = sum('total');
  const done = Math.min(total, sum('done'));
  const doneOnDay = totals[totals.length - 1] - (totals.length > 1 ? totals[totals.length - 2] : totals[0]);
  const failedBatches = sum('failedBatches');
  const failedProteins = sum('failedProteins');
  const left = Math.max(0, total - done);
  const rate = timeLeft(totals, left);
  const shown = dates.formatDate(day);

  const parts = [];
  parts.push(doneOnDay > 0
    ? `${plural(doneOnDay, 'protein', 'proteins')} had features made on ${shown}`
    : `No protein had its features made on ${shown}`);
  if (total > 0) {
    parts.push(left === 0 ? `all ${count(total)} are done` : `${count(done)} of ${count(total)} are done`);
  }
  if (rate) parts.push(`${wordsForDays(rate.days)} left at the speed of the last ${rate.basis} days (ending about ${dates.formatDate(addDays(day, Math.ceil(rate.days)))})`);
  if (failedBatches > 0 || failedProteins > 0) {
    parts.push(failedBatches > 0
      ? `${plural(failedBatches, 'batch has', 'batches have')} failed`
      : `${plural(failedProteins, 'protein has', 'proteins have')} failed`);
  }
  const sentence = `${parts.join('; ')}.`;

  const link = { label: 'Open the precompute page', path: PAGE };
  const needs = runs.filter(r => r.failedBatches > 0 || r.failedProteins > 0).slice(0, MAX_NEEDS).map(r => ({
    text: `Precompute of ${r.name}: ${r.failedBatches > 0 ? `${plural(r.failedBatches, 'batch', 'batches')} failed, ` : ''}${plural(r.failedProteins, 'protein', 'proteins')} not done`,
    link
  }));
  const hidden = runs.filter(r => r.failedBatches > 0 || r.failedProteins > 0).length - needs.length;
  if (hidden > 0) needs.push({ text: `${plural(hidden, 'more run', 'more runs')} with failed batches`, link });

  // something is going on but nothing came out of it that day
  const stalled = doneOnDay === 0 && left > 0;
  const light = needs.length > 0 ? 'problem' : stalled ? 'watch' : 'ok';

  const figures = [
    { label: `Done on ${shown}`, value: count(doneOnDay) },
    { label: 'Done so far', value: `${count(done)} of ${count(total)}` }
  ];
  if (rate) figures.push({ label: 'Time left', value: wordsForDays(rate.days) });
  figures.push({ label: 'Failed batches', value: count(failedBatches) });

  return {
    light,
    sentence,
    needs,
    figures,
    graph: { type: 'line', title: 'Proteins with features, running total', labels, values: totals, goal: total },
    links: [link]
  };
}

const wordOf = state => plan.stateWord(state);

// The figures of one run, from the database only.
async function gatherRun(pool, run, ends) {
  const jobs = await pool.query(
    "SELECT id, state, slurm_job_id, names_json FROM alphapulldown_feature_jobs WHERE run_id = ? AND mode = 'features'", [run.id]);
  const retries = await pool.query('SELECT from_job_id, job_id, name FROM alphapulldown_feature_retries WHERE run_id = ?', [run.id]);
  const names = new Set();
  jobs.forEach(j => { try { JSON.parse(j.names_json || '[]').forEach(n => names.add(n)); } catch (_) { /* a job without a readable list adds nothing */ } });

  const stamps = ends.map((_, i) => `COALESCE(SUM(finished_at < ?), 0) AS c${i}`).join(', ');
  const [row] = await pool.query(
    `SELECT COUNT(*) AS ever, COUNT(finished_at) AS stamped, ${stamps} FROM (
       SELECT MIN(COALESCE(ended_at, started_at)) AS finished_at FROM alphapulldown_feature_results
       WHERE run_id = ? AND status IN (${DONE.map(() => '?').join(', ')}) GROUP BY name) t`,
    [...ends, run.id, ...DONE]);
  const ever = Number(row.ever);
  const unstamped = ever - Number(row.stamped);
  // done at a time nobody wrote down: counted as done before the days shown
  const series = ends.map((_, i) => Number(row[`c${i}`]) + unstamped);

  let failedBatches = 0;
  let failedProteins = 0;
  if (run.status !== 'stopped') {
    const failedJobs = jobs.filter(j => FAILED_WORDS.includes(wordOf(j.state)));
    const failedRows = await pool.query(
      "SELECT DISTINCT name FROM alphapulldown_feature_results WHERE run_id = ? AND status IN ('failed', 'oom')", [run.id]);
    if (failedJobs.length > 0 || failedRows.length > 0) {
      const finished = new Set((await pool.query(
        `SELECT DISTINCT name FROM alphapulldown_feature_results WHERE run_id = ? AND status IN (${DONE.map(() => '?').join(', ')})`,
        [run.id, ...DONE])).map(r => r.name));
      const liveJobs = new Set(jobs.filter(plan.isLive).map(j => Number(j.id)));
      // a protein a batch failed on is tried once more in a job of its own
      const retrying = new Set(retries.filter(t => liveJobs.has(Number(t.job_id))).map(t => t.name));
      const open = new Set();
      for (const job of failedJobs) {
        let mine = [];
        try { mine = JSON.parse(job.names_json || '[]'); } catch (_) { mine = []; }
        const left = mine.filter(n => !finished.has(n) && !retrying.has(n));
        if (left.length > 0) {
          failedBatches += 1;
          left.forEach(n => open.add(n));
        }
      }
      failedRows.forEach(r => { if (!finished.has(r.name) && !retrying.has(r.name)) open.add(r.name); });
      failedProteins = open.size;
    }
  }
  return {
    id: Number(run.id),
    name: `run ${Number(run.id)}${run.upid ? ` (${run.upid})` : ''}`,
    status: run.status,
    total: names.size,
    done: ever,
    series,
    failedBatches,
    failedProteins
  };
}

// Which runs the day is about: the ones that still have work to do, and the
// ones that had a protein finish on that day (a run's own "running" stays
// after it is finished, so it says nothing by itself).
async function gather(pool, { from, to }) {
  const runs = await pool.query(
    `SELECT r.id, r.status, p.upid FROM alphapulldown_feature_runs r
     LEFT JOIN alphapulldown_library_proteomes p ON p.id = r.proteome_id WHERE r.mode = 'features'`);
  if (runs.length === 0) return { points: DAYS, runs: [] };
  const active = new Set((await pool.query(
    'SELECT DISTINCT run_id FROM alphapulldown_feature_results WHERE ended_at >= ? AND ended_at < ?', [from, to])).map(r => Number(r.run_id)));
  const ends = dayEnds(to, DAYS);
  const out = [];
  for (const run of runs) {
    if (run.status === 'stopped' && !active.has(Number(run.id))) continue;
    const one = await gatherRun(pool, run, ends);
    const open = one.total > one.done;
    if ((run.status !== 'stopped' && open) || active.has(one.id)) out.push(one);
  }
  return { points: DAYS, runs: out };
}

// What core calls: ({ day, from, to }) -> the report part, or null.
function builder(pool) {
  return async ({ day, from, to }) => compose(await gather(pool, { from, to }), day);
}

module.exports = { builder, compose, gather, timeLeft, labelsEndingAt, dayEnds, addDays, FAILED_WORDS };
