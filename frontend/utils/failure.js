// The short reason shown on a row for a run, batch or job that ended badly:
// "out of memory: slurmstepd: error: Detected 1 oom_kill event". `failure` is
// what the server's failureReason gives, or null.
import { slurmWord } from './featureRuns';

// A job that ended without its models: Slurm's or ABCFold's word says so.
export const endedBadly = state => /^(FAILED|CANCELLED|TIMEOUT|OUT_OF_MEMORY|NODE_FAIL|SUBMIT_FAILED|PREEMPTED|BOOT_FAIL|DEADLINE)/i.test(String(state || '').trim());

export function shortFailure(failure) {
  if (!failure) return '';
  const what = slurmWord(failure.state) || 'failed';
  const exit = failure.exitCode && failure.exitCode !== '0:0' ? ` (exit ${failure.exitCode})` : '';
  const by = failure.by ? ` by ${failure.by}` : '';
  return `${what}${by}${exit}${failure.reason ? `: ${failure.reason}` : ''}`;
}
