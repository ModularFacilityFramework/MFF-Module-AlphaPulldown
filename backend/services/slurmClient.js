// Thin wrapper around coreApi.callModule() for the Slurm module's own
// /external/* routes. There is no coreApi.slurm.* and never will be - core
// stays generic on principle (see docs/MFF-Core_module-core-api.md's
// callModule section); naming and interpreting a specific module's API is
// this module's own job, built on top of that one generic primitive.
//
// Every function here takes the CALLING USER's own token
// (req.headers.authorization, passed straight through - never a service/
// admin identity) and coreApi itself. callModule never throws - "module
// not installed", network errors, and non-2xx responses all come back as
// { ok: false, status, error } uniformly - so none of these wrappers need
// try/catch either, they just check r.ok.

// Failures keep their status/error so callers can tell "this person is not a
// registered Slurm user" (403, a per-user rejection documented in
// docs/MFF-Module-SLURM_slurm-config.md's "Access gate") apart from "the
// Slurm module is unreachable" - the two need different messages.
const { callWithToken } = require('./staffView');

const SUBMIT_TIMEOUT_MS = 60000;

// The job may be queued although no yes came back: no answer at all, or the
// Slurm module saying it timed out. Such a job is never sent again by itself.
function mayBeQueued(r) {
  return r.status === 0 || !!(r.data && r.data.reason === 'slurm_timeout');
}

// workDir must already exist on disk and already contain a submit.sh
// script plus any input files the job needs, written there by the CALLER
// (this module) before this is ever called. The Slurm module treats workDir
// as an opaque string, passed straight to `sbatch --chdir` - it never
// creates, writes into, or reads it itself (docs/MFF-Module-SLURM_slurm-config.md).
// projectId (the Science project id): given when workDir is in the project
// owner's storage, which the Slurm module then allows for a member with write
// access to the project.
async function submitJob(coreApi, token, { workDir, jobName, projectId }) {
  // Longer than core's default: giving up early leaves the job's fate unknown.
  const r = await callWithToken(coreApi, token, 'slurm', 'POST', '/external/jobs', {
    body: projectId ? { workDir, jobName, projectId: Number(projectId) } : { workDir, jobName },
    timeoutMs: SUBMIT_TIMEOUT_MS
  });
  if (!r.ok) {
    const data = r.data && typeof r.data === 'object' ? r.data : {};
    return { success: false, error: r.error, status: r.status, message: typeof data.message === 'string' ? data.message : '', mayBeQueued: mayBeQueued(r) };
  }
  return { success: true, jobId: r.data.jobId };
}

// What the user reads when a job was refused: the Slurm module's own message,
// unchanged (it can run over several lines), when it sent one.
function refusalText(refusal) {
  if (refusal.message) return refusal.message;
  if (refusal.status === 403) return 'You are not a registered Slurm user, so the job could not be submitted.';
  return `The Slurm module did not accept the job: ${refusal.error}`;
}

// A time as the Slurm module reports it: seconds since 1970 (a number or a
// numeric string), milliseconds, or a date text. null for none or nonsense.
function toDate(value) {
  if (value === null || value === undefined || value === '' || value === 0 || value === '0') return null;
  const n = typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value)) ? Number(value) : NaN;
  const date = Number.isNaN(n) ? new Date(value) : new Date(n < 1e11 ? n * 1000 : n);
  return Number.isNaN(date.getTime()) || date.getTime() <= 0 ? null : date;
}

async function getJobStatus(coreApi, token, jobId) {
  const r = await callWithToken(coreApi, token, 'slurm', 'GET', `/external/jobs/${jobId}`);
  if (!r.ok) return { success: false, error: r.error, status: r.status };
  return { success: true, ...r.data };
}

// A job that already finished answers 409 "Job already finished"; that is the
// state the caller wanted, so it is reported as success with alreadyFinished.
// pendingOnly: only a job that has not started is cancelled (the Slurm module runs scancel --state=PENDING); a job that
// has started is never touched, and the answer says so ({ started: true, state }). MFF never cancels a running job.
async function cancelJob(coreApi, token, jobId, { pendingOnly = false } = {}) {
  const r = await callWithToken(coreApi, token, 'slurm', 'POST', `/external/jobs/${jobId}/cancel`, pendingOnly ? { body: { pendingOnly: true } } : undefined);
  if (r.ok) {
    const data = r.data && typeof r.data === 'object' ? r.data : {};
    if (pendingOnly) return { success: true, cancelled: data.cancelled === true, started: data.started === true, state: String(data.state || ''), alreadyFinished: data.cancelled !== true && data.started === true };
    return { success: true };
  }
  if (r.status === 409) return { success: true, alreadyFinished: true };
  const outdated = r.status === 503 && r.data && r.data.reason === 'launcher_outdated';
  return { success: false, error: outdated ? "The Slurm module's launcher is out of date, so nothing was cancelled" : r.error, status: r.status };
}

// No listJobFiles/downloadJobFile here - the Slurm module provides no
// file-listing/download routes at all (it never reads workDir's contents, so
// it can't serve them back). This module wrote workDir in the first place,
// so it reads its own files straight off disk itself.

module.exports = { toDate, mayBeQueued, submitJob, refusalText, getJobStatus, cancelJob };
