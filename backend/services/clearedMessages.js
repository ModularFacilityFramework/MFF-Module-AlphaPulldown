// The message lines under a run of the Precompute progress table (N failed: why, preempted N times, Slurm: why) that
// someone cleared: each is hidden for everybody until something new happens to it. Only the line is hidden; the
// counts, the jobs and the run's events are not touched. A line comes back when its count has grown since it was
// cleared (a new failure, a new preemption), or, for the Slurm line, when it says something else or more jobs gave it.
const crypto = require('crypto');

const KINDS = ['failure', 'preemption', 'problem'];

// One row of the table for each line: a failure line by its reason; the other two kinds are one line each.
const keyOf = (kind, reason) => crypto.createHash('sha1').update(`${kind}\n${kind === 'failure' ? String(reason || '') : ''}`).digest('hex');

// Everything cleared for a run, by key: { seen, reason }.
async function load(conn, runId) {
  const rows = await conn.query('SELECT kind, reason_key, reason, seen FROM alphapulldown_feature_run_cleared WHERE run_id = ?', [runId]);
  return new Map(rows.map(r => [`${r.kind}/${r.reason_key}`, { seen: Number(r.seen), reason: r.reason }]));
}

// What the run's lines are now, without those cleared. messages: { failures: [{ reason, count }], preemption: { count },
// problem, problemCount }. The preemption line keeps its numbers; `cleared` says it is not to be shown.
function apply(cleared, messages) {
  const of = (kind, reason) => cleared.get(`${kind}/${keyOf(kind, reason)}`);
  const preempted = of('preemption', '');
  const problem = of('problem', '');
  return {
    failures: (messages.failures || []).filter(g => { const c = of('failure', g.reason); return !c || g.count > c.seen; }),
    preemption: { ...messages.preemption, cleared: !!preempted && Number(messages.preemption.count) <= preempted.seen },
    problem: problem && problem.reason === messages.problem && Number(messages.problemCount || 0) <= problem.seen ? '' : messages.problem
  };
}

// Clears one line as it is now. Returns false when there is no such line (it went away on its own).
async function clear(conn, runId, userId, { kind, reason }, messages) {
  if (!KINDS.includes(kind)) return false;
  let seen = 0;
  let text = '';
  if (kind === 'failure') {
    const group = (messages.failures || []).find(g => g.reason === reason);
    if (!group) return false;
    seen = Number(group.count);
    text = group.reason;
  } else if (kind === 'preemption') {
    seen = Number(messages.preemption && messages.preemption.count);
    if (!(seen > 0)) return false;
  } else {
    text = String(messages.problem || '');
    if (!text) return false;
    seen = Number(messages.problemCount || 0);
  }
  await conn.query(
    `INSERT INTO alphapulldown_feature_run_cleared (run_id, kind, reason_key, reason, seen, cleared_by) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE reason = VALUES(reason), seen = VALUES(seen), cleared_by = VALUES(cleared_by), cleared_at = CURRENT_TIMESTAMP`,
    [runId, kind, keyOf(kind, text), text, seen, userId]
  );
  return true;
}

module.exports = { load, apply, clear, keyOf, KINDS };
