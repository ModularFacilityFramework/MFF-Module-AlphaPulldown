// Why a job, batch or run did not finish, in the words a person can use: the
// last complaint of the job's own log, what Slurm said (state, exit code,
// reason, node, who cancelled it) and when. The screen shows it on the row
// (short) and in the details (all of it).
const workspaceFiles = require('./workspaceFiles');

const TAIL_BYTES = 16 * 1024;
const REASON_CHARS = 300;
// what a log line says when it is the complaint
const COMPLAINT = /(\b\w*(Error|Exception)\b|Traceback|Killed|out of memory|oom[- ]kill|No space left|Segmentation|fatal|cannot |can't |denied|not found|Input\/output|\bfailed\b|DUE TO|CANCELLED AT)/i;
// lines that only repeat the stack or a progress bar
const NOISE = /^(\s*File "|\s+at |#\d+ |\s*\^+\s*$|\s*[=#>-]{3,})/;

// The line of a log that says what went wrong: the last one that reads like a
// complaint, else the last line there is. '' for an empty log.
function lastErrorLine(text, limit = REASON_CHARS) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !NOISE.test(l));
  if (lines.length === 0) return '';
  const found = lines.slice().reverse().find(l => COMPLAINT.test(l)) || lines[lines.length - 1];
  return found.length > limit ? `${found.slice(0, limit - 1)}…` : found;
}

// The end of a file in the user's workspace; '' when it is not there.
async function tailOf(root, file, bytes = TAIL_BYTES) {
  let handle;
  try {
    handle = await workspaceFiles.openForRead(root, file);
  } catch (err) {
    if (err.code === 'ENOENT' || err.outsideWorkspace) return '';
    throw err;
  }
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

// The Slurm module's times are epoch seconds (or milliseconds, or a date text).
function isoOf(value) {
  if (value === null || value === undefined || value === '' || value === 0 || value === '0') return null;
  const n = typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value)) ? Number(value) : NaN;
  const date = Number.isNaN(n) ? new Date(value) : new Date(n < 1e11 ? n * 1000 : n);
  return Number.isNaN(date.getTime()) || date.getTime() <= 0 ? null : date.toISOString();
}

const first = (...values) => values.find(v => v !== undefined && v !== null && v !== '');

// What the Slurm module says of an ended job, whatever it calls the fields:
// { exitCode, slurmReason, node, by, endedAt }. Anything it does not say is null.
function fromStatus(status) {
  const s = status || {};
  const state = String(first(s.state, '') || '');
  const byState = /\bby\s+(\S+)/i.exec(state);
  const exit = first(s.exitCode, s.exit_code, s.exit);
  const signal = first(s.exitSignal, s.exit_signal);
  const stepWord = [].concat(s.stepStates || []).map(w => String(w).toUpperCase()).find(w => w === 'OUT_OF_MEMORY');
  return {
    exitCode: exit === undefined ? null : `${exit}${signal ? ` (signal ${signal})` : ''}`,
    outOfMemoryStep: !!stepWord,
    slurmReason: String(first(s.reason, s.Reason, '') || '') || null,
    elapsedSeconds: Number.isFinite(Number(s.elapsedSeconds)) && s.elapsedSeconds !== null ? Number(s.elapsedSeconds) : null,
    node: String(first(s.node, s.nodes, s.nodeList, s.node_list, '') || '') || null,
    by: String(first(s.cancelledBy, s.cancelled_by, byState && byState[1], '') || '') || null,
    endedAt: isoOf(first(s.endedAt, s.ended_at))
  };
}

// One record for the screen. `state` is Slurm's word, `log` what the job's
// error file ended with, `status` the Slurm module's answer (may be missing).
function describe({ state, log, status, endedAt, node }) {
  const slurm = fromStatus(status);
  const by = slurm.by || ((/\bby\s+(\S+)/i.exec(String(state || '')) || [])[1] || null);
  return {
    state: String(state || ''),
    reason: lastErrorLine(log),
    exitCode: slurm.exitCode,
    outOfMemoryStep: slurm.outOfMemoryStep,
    elapsedSeconds: slurm.elapsedSeconds,
    slurmReason: slurm.slurmReason,
    node: slurm.node || node || null,
    by,
    endedAt: slurm.endedAt || endedAt || null
  };
}

// The failed proteins of a run grouped by what they said, most often first:
// [{ reason, count, status }]. `failed` is the run's list ({ status, error, exit }).
function groupFailures(failed, limit = 4) {
  const groups = new Map();
  for (const f of failed || []) {
    const said = lastErrorLine(f.error) || (f.status === 'oom' ? 'Out of memory: the search was killed for lack of memory.' : `Failed${f.exit !== undefined && f.exit !== null ? ` (exit ${f.exit})` : ''}`);
    const group = groups.get(said) || { reason: said, count: 0, status: f.status };
    group.count += 1;
    groups.set(said, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}

const isBad = state => {
  const word = String(state || '').trim().split(/[\s+]/)[0].toUpperCase();
  return !!word && !['COMPLETED', 'PENDING', 'RUNNING', 'COMPLETING', 'CONFIGURING', 'SUBMITTING', 'PREPARING', 'WAITING', 'REQUEUED', 'RESIZING', 'SUSPENDED'].includes(word);
};

module.exports = { groupFailures, lastErrorLine, tailOf, fromStatus, describe, isBad, TAIL_BYTES };
