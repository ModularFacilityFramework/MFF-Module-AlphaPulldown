// Thin wrapper around coreApi.callModule() for the ABCFold module, the same
// way slurmClient.js wraps the Slurm module. Core stays generic (there is no
// coreApi.abcfold); naming and interpreting ABCFold's API is this module's job.
//
// Every function takes the CALLING USER's own token and coreApi. callModule
// never throws - failures come back as { ok: false, status, error } - so
// nothing here needs a try/catch, it checks r.ok.
//
// THE CONTRACT BELOW WAS ASSUMED; the module's own notes (docs/MFF-Module_ABCFold_dev-setup.md, 0.1.130 and 0.1.131) now confirm POST /jobs with projectId, per-protein copies and featuresPath, GET /jobs/:id/scores.
// (older text follows:) THE CONTRACT BELOW IS ASSUMED, NOT DOCUMENTED. The ABCFold module has no
// written cross-module API yet (requests/A2); this is the shape of its own UI
// routes as this module's scaffold knew them. It is the only file that knows
// it, so when A2 lands this is the one place to check and change.
//
//   POST /jobs   { name, sequences: [{ type: 'protein', id, sequence,
//                  unpairedMsaPath? }], modelSeeds: [1..n], models: ['alphafold3'],
//                  templates, gpuCount, mmseqs2? }
//                -> 201 { id, status, slurm_job_id, ... }  (creates AND submits)
//   GET  /jobs/:id/status
//                -> { state, submittedAt, startedAt, endedAt, ... }  (Slurm's own words)
//
// unpairedMsaPath is only honoured once request A1 is done; before that the
// ABCFold module ignores it and searches for its own MSAs.

const CREATE_TIMEOUT_MS = 60000;
const { mayBeQueued } = require('./slurmClient');
const { callWithToken } = require('./staffView');

// ABCFold answers with its own job row; the Slurm job id may be missing, in
// which case the pair can be followed but not cancelled from here.
async function createJob(coreApi, token, body) {
  const r = await callWithToken(coreApi, token, 'abcfold', 'POST', '/jobs', { body, timeoutMs: CREATE_TIMEOUT_MS });
  if (!r.ok) return { success: false, error: r.error || `ABCFold answered ${r.status}`, status: r.status, mayBeQueued: mayBeQueued(r) };
  const data = r.data || {};
  const jobId = data.id !== undefined ? data.id : data.jobId;
  if (jobId === undefined || jobId === null) return { success: false, error: 'The ABCFold module answered without a job id.', status: 502 };
  const slurmJobId = data.slurm_job_id !== undefined ? data.slurm_job_id : data.slurmJobId;
  return {
    success: true,
    jobId: String(jobId),
    slurmJobId: slurmJobId === undefined || slurmJobId === null ? null : String(slurmJobId),
    state: typeof data.status === 'string' && data.status ? data.status : (typeof data.state === 'string' ? data.state : null)
  };
}

async function getJobStatus(coreApi, token, jobId) {
  const r = await callWithToken(coreApi, token, 'abcfold', 'GET', `/jobs/${encodeURIComponent(jobId)}/status`);
  if (!r.ok) return { success: false, error: r.error || `ABCFold answered ${r.status}`, status: r.status };
  return { success: true, ...(r.data || {}) };
}

// The numbers of a finished job, as ABCFold 0.1.131 or later gives them:
// { engines: [ { engine, best, models: [ { iptm, ptm, rankingScore, clash,
// chainPairIptm, modelFile, ... } ] } ] }. Empty while the job is queued.
async function getScores(coreApi, token, jobId) {
  const r = await callWithToken(coreApi, token, 'abcfold', 'GET', `/jobs/${encodeURIComponent(jobId)}/scores`);
  if (!r.ok) return { success: false, error: r.error || `ABCFold answered ${r.status}`, status: r.status };
  return { success: true, data: r.data || {} };
}

// Cancels a job that is still queued inside ABCFold (POST /jobs/:id/cancel, own
// jobs only). Answers { success } or { success: false, sent: true } when the job
// is not waiting any more (it has been sent to Slurm or has ended), or
// { success: false, busy: true } when ABCFold's queue was busy (try again).
// pendingOnly ("Cancel not running"): a job that has started is left to finish, the answer says started: true.
// Without it ("Cancel all including running") a running job is stopped too.
async function cancelQueued(coreApi, token, jobId, { pendingOnly = false } = {}) {
  const r = await callWithToken(coreApi, token, 'abcfold', 'POST', `/jobs/${encodeURIComponent(jobId)}/cancel`, pendingOnly ? { timeoutMs: 25000, body: { pendingOnly: true } } : { timeoutMs: 25000 });
  if (r.ok) {
    const data = r.data && typeof r.data === 'object' ? r.data : {};
    if (pendingOnly && data.cancelled === false && data.started === true) return { success: true, started: true };
    return { success: true };
  }
  const text = String(r.error || '');
  if (r.status === 409 && /busy/i.test(text)) return { success: false, busy: true, error: text, status: r.status };
  if (r.status === 409) return { success: false, sent: true, error: text, status: r.status };
  return { success: false, error: text || `ABCFold answered ${r.status}`, status: r.status };
}

// One file of a job's folder, by its name relative to that folder (the names
// ABCFold gives in its scores and file list). Answers the bytes; ABCFold sends
// them raw, so core hands them over as a Buffer (text of an unknown type or a
// JSON file that core already read are turned back into bytes).
const FILE_TIMEOUT_MS = 60000;
async function getFile(coreApi, token, jobId, file) {
  const r = await callWithToken(coreApi, token, 'abcfold', 'GET', `/jobs/${encodeURIComponent(jobId)}/download`, { params: { file }, timeoutMs: FILE_TIMEOUT_MS });
  if (!r.ok) return { success: false, error: r.error || `ABCFold answered ${r.status}`, status: r.status };
  const data = r.data;
  let bytes;
  if (Buffer.isBuffer(data)) bytes = data;
  else if (typeof data === 'string') bytes = Buffer.from(data, 'utf8');
  else if (data === null || data === undefined) bytes = Buffer.alloc(0);
  else bytes = Buffer.from(JSON.stringify(data), 'utf8');
  return { success: true, bytes };
}

// What stopped a job that did not finish: { job: { status, stage, exitCode,
// failureReason, ... }, logs: { stderr, stdout, ... } } (the tails of the logs
// with the server's paths taken out).
async function getDiagnosis(coreApi, token, jobId) {
  const r = await callWithToken(coreApi, token, 'abcfold', 'GET', `/jobs/${encodeURIComponent(jobId)}/diagnosis`);
  if (!r.ok) return { success: false, error: r.error || `ABCFold answered ${r.status}`, status: r.status };
  return { success: true, data: r.data || {} };
}

// A ticket to open a job's report page (POST /jobs/:id/report-ticket): { ticket, entry }.
// The ticket is the credential of the page, so it is asked for at each click and passed on, never kept.
async function getReportTicket(coreApi, token, jobId) {
  const r = await callWithToken(coreApi, token, 'abcfold', 'POST', `/jobs/${encodeURIComponent(jobId)}/report-ticket`);
  if (!r.ok) return { success: false, error: r.status === 404 ? 'ABCFold has no report for this job (it was run without one, or has not finished).' : (r.error || `ABCFold answered ${r.status}`), status: r.status };
  const data = r.data || {};
  if (typeof data.ticket !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(data.ticket)) return { success: false, error: 'ABCFold gave no usable report ticket.', status: 502 };
  return { success: true, ticket: data.ticket, entry: typeof data.entry === 'string' && /^[A-Za-z0-9_./-]+$/.test(data.entry) ? data.entry : 'index.html' };
}

module.exports = { createJob, getJobStatus, getScores, getFile, getDiagnosis, getReportTicket, cancelQueued };
