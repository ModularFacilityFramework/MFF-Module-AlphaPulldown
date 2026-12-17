const test = require('node:test');
const assert = require('node:assert');
const { compose, gather, timeLeft, labelsEndingAt, dayEnds, addDays } = require('./dailyReport');

const DAY = '2026-12-16';
const run = (over = {}) => ({ id: 3, name: 'run 3 (UP000005640)', status: 'running', total: 1000, done: 400, series: Array(14).fill(0), failedBatches: 0, failedProteins: 0, ...over });
// 14 days that end with `last`, growing by `step` a day
const growing = (last, step) => Array.from({ length: 14 }, (_, i) => last - step * (13 - i));

test('days are counted backwards from the one that ended, as calendar days', () => {
  const labels = labelsEndingAt(DAY);
  assert.equal(labels.length, 14);
  assert.equal(labels[13], '2026-12-16');
  assert.equal(labels[0], '2026-12-03');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  const ends = dayEnds(new Date(2026, 11, 17));
  assert.equal(ends[13].getDate(), 17);
  assert.equal(ends[12].getDate(), 16);
});

test('the time left comes from the real speed and is left out when there is too little', () => {
  const steady = growing(400, 50);
  const left = timeLeft(steady, 600);
  assert.equal(Math.round(left.days), 12);
  assert.equal(left.basis, 7);
  // a run that began two days ago: its own two days, not seven
  const young = [...Array(11).fill(0), 100, 200, 300].slice(-14);
  assert.equal(timeLeft(young, 600).basis, 3);
  assert.equal(timeLeft([...Array(13).fill(0), 10], 600), null, 'one day, a few proteins');
  assert.equal(timeLeft(Array(14).fill(0), 600), null, 'no progress');
  assert.equal(timeLeft(steady, 0), null, 'nothing left');
});

test('a good day says what was done, how far it is and how long is left, in day month year', () => {
  const out = compose({ points: 14, runs: [run({ series: growing(400, 50), done: 400 })] }, DAY);
  assert.equal(out.light, 'ok');
  assert.match(out.sentence, /50 proteins had features made on 16\/12\/2026/);
  assert.match(out.sentence, /400 of 1,000 are done/);
  assert.match(out.sentence, /about 12 days left at the speed of the last 7 days \(ending about 28\/12\/2026\)/);
  assert.deepEqual(out.needs, []);
  assert.equal(out.figures.length <= 4, true);
  assert.equal(out.graph.type, 'line');
  assert.equal(out.graph.labels.length, 14);
  assert.equal(out.graph.values[13], 400);
  assert.equal(out.graph.goal, 1000);
  assert.ok(out.links.every(l => l.path.startsWith('/')));
  assert.doesNotMatch(out.sentence, /20\d\d-\d\d-\d\d/, 'no year-first date in the words');
});

test('failed batches are an item that needs someone, with the link', () => {
  const out = compose({ points: 14, runs: [run({ series: growing(400, 50), failedBatches: 2, failedProteins: 14 })] }, DAY);
  assert.equal(out.light, 'problem');
  assert.equal(out.needs.length, 1);
  assert.match(out.needs[0].text, /2 batches failed, 14 proteins not done/);
  assert.equal(out.needs[0].link.path, '/dashboard?tab=alphapulldown');
  assert.match(out.sentence, /2 batches have failed/);
});

test('a day with nothing finished while work is left is to watch, not a problem', () => {
  const out = compose({ points: 14, runs: [run({ series: Array(14).fill(400) })] }, DAY);
  assert.equal(out.light, 'watch');
  assert.match(out.sentence, /No protein had its features made on 16\/12\/2026/);
  assert.ok(!out.figures.some(f => f.label === 'Time left'));
});

test('a run that ended that day says all are done; no run at all says nothing', () => {
  const out = compose({ points: 14, runs: [run({ total: 400, done: 400, series: growing(400, 30) })] }, DAY);
  assert.equal(out.light, 'ok');
  assert.match(out.sentence, /all 400 are done/);
  assert.equal(compose({ points: 14, runs: [] }, DAY), null);
});

// A pool that answers by what the statement asks for.
function pool({ runs, jobs = [], retries = [], results = [], failedNames = [], doneNames = [], active = [], cumulative = 0 }) {
  return {
    async query(sql, values) {
      if (/FROM alphapulldown_feature_runs/.test(sql)) return runs;
      if (/DISTINCT run_id/.test(sql)) return active.map(run_id => ({ run_id }));
      if (/alphapulldown_feature_jobs/.test(sql)) return jobs;
      if (/alphapulldown_feature_retries/.test(sql)) return retries;
      if (/COUNT\(\*\) AS ever/.test(sql)) {
        const row = { ever: cumulative, stamped: cumulative };
        values.slice(0, 14).forEach((_, i) => { row[`c${i}`] = String(cumulative); });
        return [row];
      }
      if (/'failed', 'oom'/.test(sql)) return failedNames.map(name => ({ name }));
      if (/SELECT DISTINCT name/.test(sql)) return doneNames.map(name => ({ name }));
      throw new Error(`unexpected: ${sql}`);
    }
  };
}
const names = list => JSON.stringify(list);
const when = { from: new Date(2026, 11, 16), to: new Date(2026, 11, 17) };

test('preempted batches are not failures; a failed batch with proteins left is', async () => {
  const data = await gather(pool({
    runs: [{ id: 3, status: 'running', upid: 'UP1' }],
    jobs: [
      { id: 1, state: 'PREEMPTED', slurm_job_id: '10', names_json: names(['A', 'B']) },
      { id: 2, state: 'NODE_FAIL', slurm_job_id: '11', names_json: names(['C']) },
      { id: 3, state: 'TIMEOUT', slurm_job_id: '12', names_json: names(['D', 'E', 'F']) },
      { id: 4, state: 'FAILED', slurm_job_id: '13', names_json: names(['G']) },
      { id: 5, state: 'CANCELLED by 12', slurm_job_id: '14', names_json: names(['H']) }
    ],
    doneNames: ['D', 'G'],
    cumulative: 2
  }), when);
  assert.equal(data.runs.length, 1);
  const r = data.runs[0];
  assert.equal(r.total, 8);
  assert.equal(r.failedBatches, 1, 'the timed out one still has E and F; G was done by the time it ended');
  assert.equal(r.failedProteins, 2);
});

test('a protein tried again in a live job of its own is not reported yet', async () => {
  const data = await gather(pool({
    runs: [{ id: 3, status: 'running', upid: 'UP1' }],
    jobs: [
      { id: 3, state: 'COMPLETED', slurm_job_id: '12', names_json: names(['D', 'E']) },
      { id: 9, state: 'PENDING', slurm_job_id: '99', names_json: names(['E']) }
    ],
    retries: [{ from_job_id: 3, job_id: 9, name: 'E' }],
    failedNames: ['E'],
    cumulative: 1
  }), when);
  assert.equal(data.runs[0].failedProteins, 0);
  assert.equal(data.runs[0].failedBatches, 0);
});

test('a stopped run reports no failures, and a finished one that did nothing that day is left out', async () => {
  const stopped = await gather(pool({
    runs: [{ id: 3, status: 'stopped', upid: 'UP1' }],
    jobs: [{ id: 3, state: 'FAILED', slurm_job_id: '12', names_json: names(['D']) }],
    active: [3], cumulative: 0
  }), when);
  assert.equal(stopped.runs[0].failedBatches, 0);
  const finished = await gather(pool({
    runs: [{ id: 4, status: 'running', upid: 'UP2' }],
    jobs: [{ id: 5, state: 'COMPLETED', slurm_job_id: '1', names_json: names(['A', 'B']) }],
    cumulative: 2
  }), when);
  assert.deepEqual(finished.runs, []);
});
