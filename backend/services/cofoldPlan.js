// What the old co-folding runs' items are, still shown in the project's run
// list and moved into Science projects: how an item's state falls into the
// progress groups, and how a list of lengths describes itself. Pure functions -
// no database, no disk, no ABCFold.

const { isTerminalState } = require('./msaPlan');

// A pair is finished (nothing more will happen to it without a retry) when
// Slurm says so, or when it could never be submitted.
function isFinishedState(state) {
  return state === 'SUBMIT_FAILED' || isTerminalState(state);
}

function firstWord(state) {
  return String(state).trim().split(/[\s+]/)[0].toUpperCase();
}

// The buckets the progress bar shows.
function stateGroup(state) {
  if (state === 'QUEUED') return 'queued';
  if (state === 'SUBMITTING') return 'running';
  const word = firstWord(state);
  if (word === 'COMPLETED') return 'done';
  if (word === 'CANCELLED' || word === 'REVOKED') return 'cancelled';
  if (isFinishedState(state)) return 'failed';
  return 'running';
}

// Spreads the same "describe a set of jobs" shape as sequenceStats.js gives
// (count, min, max, total, atMost) over an explicit list of lengths.
function describeLengths(lengths) {
  if (lengths.length === 0) return null;
  const sorted = lengths.slice().sort((a, b) => a - b);
  return {
    count: sorted.length,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    total: sorted.reduce((acc, v) => acc + v, 0),
    atMost: x => {
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] <= x) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }
  };
}

module.exports = { stateGroup, describeLengths };
