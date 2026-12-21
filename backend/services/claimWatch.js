// The claims jobs make on a sequence in the shared store (`.locks/<stem>.claim`, see run_one.sh): one job searches
// a sequence, any other waits for it. The senders look here before they send a job for a sequence that another
// job is already searching, so no slot is spent on a job that would only wait.
const path = require('path');
const files = require('./workspaceFiles');

// A claim whose job Slurm's queue does not show is still believed for this long (the queue seen may be only the owner's).
const BELIEVED_SECONDS = 120;

// { jobId, at } from the claim file, null when there is none or it cannot be read (a file that is not an ordinary
// file, or has a second name, is refused by workspaceFiles: such a claim is not believed, the job itself decides).
async function readClaim(libraryDir, claimFile) {
  let text;
  try {
    text = await files.readFile(libraryDir, claimFile, 'utf8', { maxBytes: 512 });
  } catch (err) {
    return null;
  }
  const [id, , at] = text.trim().split(/\s+/);
  if (!/^\d{1,12}$/.test(id || '')) return null;
  return { jobId: id, at: /^\d{1,12}$/.test(at || '') ? Number(at) : 0 };
}

// Is another job searching this sequence now? queueIds: the ids Slurm has (a Set, or a function that gives one), or null when not known.
async function isClaimed(libraryDir, claimFile, { queueIds = null, ownJobId = '', now = Date.now() } = {}) {
  if (!libraryDir || !claimFile) return false;
  const claim = await readClaim(libraryDir, claimFile);
  if (!claim || claim.jobId === String(ownJobId)) return false;
  // (asked only when there is a claim to ask about)
  const ids = typeof queueIds === 'function' ? await queueIds() : queueIds;
  if (ids && ids.has(claim.jobId)) return true;
  return claim.at > 0 && now / 1000 - claim.at < BELIEVED_SECONDS;
}

// Where the claims of a job's sequences are, from the folder the job was written in (msa_stems.txt and msa_targets.txt).
async function claimFilesOfFolder(libraryDir, folder) {
  const read = name => files.readFile(libraryDir, path.join(folder, name), 'utf8', { maxBytes: 4 * 1024 * 1024 }).then(t => t.split('\n').filter(Boolean)).catch(() => []);
  const [stems, targets] = await Promise.all([read('msa_stems.txt'), read('msa_targets.txt')]);
  return stems.map((stem, i) => (targets[i] && /^[\w.-]+$/.test(stem) ? path.join(targets[i], '.locks', `${stem}.claim`) : null)).filter(Boolean);
}

module.exports = { readClaim, isClaimed, claimFilesOfFolder, BELIEVED_SECONDS };
