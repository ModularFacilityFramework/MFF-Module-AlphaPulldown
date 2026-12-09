// Why a fold or a batch stopped, in one line, from the end of what the job
// wrote: the fold's own log first, then Slurm's error and output files.

const MAX_REASON_CHARS = 300;
const ERROR_LINE = /(^|[\s.:])([A-Za-z_]*(Error|Exception)\b|Traceback|error:|Permission denied|No such file|not found|cannot|could not|Killed|out of memory|Stopped before)/i;

// eslint-disable-next-line no-control-regex
const COLOUR = /\x1b\[[0-9;]*m/g;

function clean(line) {
  const text = String(line).replace(COLOUR, '').replace(/\s+/g, ' ').trim();
  return text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS - 1)}…` : text;
}

// The last line that reads like an error (a Python traceback ends with its
// exception), else the last line of the text; '' when there is none.
function reasonFrom(text) {
  const lines = String(text || '').split(/\r?\n/).map(clean).filter(Boolean);
  if (lines.length === 0) return '';
  // (a wrapper's "Command ... returned non-zero exit status" only repeats that its child failed)
  const wrapper = line => /^Traceback/i.test(line) || /CalledProcessError|returned non-zero exit status/.test(line);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (ERROR_LINE.test(lines[i]) && !wrapper(lines[i])) return lines[i];
  }
  return lines[lines.length - 1];
}

// texts: the candidates in order of preference (fold log, slurm.err, slurm.out).
function firstReason(texts) {
  for (const text of texts) {
    const reason = reasonFrom(text);
    if (reason) return reason;
  }
  return '';
}

module.exports = { reasonFrom, firstReason };
