// The words of the Genetic databases tab.
import { formatBytes, count } from './libraryFormat';
import { formatDateTime } from './dates';
import { hoursMinutes } from './featureRuns';

export const STATUS = {
  up_to_date: 'up to date',
  update_available: 'update available',
  updating: 'updating',
  failed: 'failed',
  stopped: 'stopped',
  missing: 'missing',
  unknown: 'unknown'
};

export const isLive = job => !!job && (job.state === 'running' || job.state === 'stopping');

// How far a job is, 0 to 1; null when that cannot be told.
export function fraction(job) {
  if (job.bytesTotal > 0) return Math.min(1, job.bytesDone / job.bytesTotal);
  if (job.filesTotal > 0) return Math.min(1, job.filesDone / job.filesTotal);
  return null;
}

export function progressLine(job, now = Date.now()) {
  const parts = [];
  if (job.bytesTotal > 0) parts.push(`${formatBytes(job.bytesDone)} of ${formatBytes(job.bytesTotal)}`);
  else if (job.bytesDone > 0) parts.push(formatBytes(job.bytesDone));
  if (job.filesTotal > 0) parts.push(`${count(job.filesDone)} of ${count(job.filesTotal)} files`);
  if (job.bytesPerSecond > 0) parts.push(`${formatBytes(job.bytesPerSecond)}/s`);
  parts.push(`${hoursMinutes(job.elapsedSeconds)} so far`);
  if (job.secondsLeft !== null && job.secondsLeft !== undefined) {
    parts.push(`this step ends about ${formatDateTime(new Date(now + job.secondsLeft * 1000))} (${hoursMinutes(job.secondsLeft)} left)`);
  }
  return parts.join(' · ');
}

export const actionName = job => (job.kind === 'check' ? 'Check' : 'Update');

// What Update asks before it starts.
export function confirmText(db) {
  if (db.group === 'pdb' || db.id === 'pdb_mmcif' || db.id === 'pdb_seqres') {
    return 'Update the PDB structures and sequences now? Only new and changed entries are downloaded, then pdb_seqres is replaced. It can take hours.';
  }
  const size = db.bytes ? ` (about ${formatBytes(db.bytes)} once unpacked)` : '';
  const again = db.status === 'up_to_date' ? ' It is up to date: this downloads the same release again.' : '';
  return `Download ${db.name} again${size}? The old file stays in use until the new one is whole.${again}`;
}
