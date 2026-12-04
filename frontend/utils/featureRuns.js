// Words and figures for the precomputed features of a proteome.
import { count } from './libraryFormat';

export const STATE_WORDS = {
  running: 'running', stopping: 'stopping', stopped: 'stopped', finished: 'finished', interrupted: 'interrupted'
};
export const isGoing = run => !!run && (run.state === 'running' || run.state === 'stopping');

export function progressText(run) {
  const c = run.counts;
  return `Features ${STATE_WORDS[run.state] || run.state}: ${count(c.done)} done, ${count(c.running)} running, ${count(c.failed)} failed, ${count(c.left)} left`;
}

// About how long, in the two largest units.
export function duration(seconds) {
  if (seconds === null || seconds === undefined) return '';
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${Math.round(seconds / 360) / 10} hours`;
  return `${Math.round(seconds / 8640) / 10} days`;
}
