// Small helpers the MSA and Co-folding tabs share: how an error from the
// module's routes reads, how a Slurm state colours its chip, how a time shows.
import { formatDateTime } from '../utils/dates';

const BAD_STATES = ['FAILED', 'TIMEOUT', 'OUT_OF_MEMORY', 'NODE_FAIL', 'BOOT_FAIL', 'DEADLINE', 'SUBMIT_FAILED'];

export function errorText(err) {
  return err.response?.data?.error || err.message;
}

// The shared chip (core's mff-chip) in the colour of a Slurm state.
export function badgeClass(state) {
  const word = String(state).split(/[\s+]/)[0];
  if (word === 'COMPLETED') return 'mff-chip mff-chip-ok';
  if (BAD_STATES.includes(word)) return 'mff-chip mff-chip-danger';
  if (word === 'RUNNING' || word === 'COMPLETING' || word === 'SUBMITTING') return 'mff-chip mff-chip-info';
  return 'mff-chip mff-chip-muted';
}

export function formatWhen(value) {
  return formatDateTime(value) || '—';
}
