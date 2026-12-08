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
