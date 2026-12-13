// What a failed search means: why it failed, whether memory is what it ran out
// of, and what its one further try asks for. Pure functions.
const plan = require('./msaPlan');

// `timeout` ends a protein that ran past its time limit with this: it would
// only do the same again, so it is not tried again.
const TIME_LIMIT_EXIT = 124;
// A further try after running out of memory asks for twice as much, at least
// and at most these (MB). The most is what the site's large nodes can give.
const RETRY_LEAST_MB = 160 * 1024;
const RETRY_MOST_MB = 600 * 1024;
const REASON_CHARS = 600;

// A search program killed for memory leaves nothing on its error output; jobs
// made before the scripts counted memory kills show only that.
function outOfMemory(status, log) {
  return status === 'oom' || /stderr begin:[ \t]*\r?\n[^\n]*stderr end/.test(log)
    || /std::bad_alloc|MemoryError|allocation of \d+ bytes failed|Cannot allocate memory/.test(log);
}

// log: the end of the protein's log. The job's own note says where it failed,
// with what exit and memory; the program's last complaint says what it said.
function reason({ status, exit, log }) {
  const lines = String(log).split('\n').map(l => l.trim()).filter(Boolean);
  const note = lines.filter(l => /^(Out of memory|Failed): /.test(l)).pop() || '';
  if (exit === TIME_LIMIT_EXIT) return `It ran longer than the time limit for one protein. ${note}`.trim().slice(0, REASON_CHARS);
  if (status === 'oom') return (note || 'Out of memory: the search was killed for lack of memory.').slice(0, REASON_CHARS);
  const others = lines.filter(l => !/^(Out of memory|Failed): /.test(l));
  if (!note) return others.join('\n').slice(-500);
  const said = others.filter(l => /(Error\b|failed|No space|Input\/output)/i.test(l)).pop() || others[others.length - 1] || '';
  return `${note} ${said}`.trim().slice(0, REASON_CHARS);
}

// The memory a batch's submit.sh asked for (MB), 0 when it does not say.
function memoryOf(script) {
  const found = /^#SBATCH --mem=(\S+)$/m.exec(String(script));
  return (found && plan.parseMemMB(found[1])) || 0;
}

// asked: what the job that failed had (MB); setup: the Setup value.
function memoryMB({ asked, outOfMemory: ranOut, setup }) {
  const had = asked || plan.parseMemMB(setup);
  if (!ranOut) return had;
  return Math.max(had, Math.min(Math.max(2 * had, RETRY_LEAST_MB), RETRY_MOST_MB));
}

module.exports = { outOfMemory, reason, memoryOf, memoryMB, TIME_LIMIT_EXIT };
