/* eslint-disable no-template-curly-in-string -- shell snippets are written as plain strings */
// What one feature run is: which proteins, what the job asks Slurm for, and
// the scripts that do the work. The stage is AlphaPulldown's first step -
// create_individual_features.py with the AlphaFold 3 data pipeline, which
// searches the cluster's genetic databases and writes one
// <name>_af3_input.json.xz of input features per protein. Pure functions - no
// database, no disk, no Slurm - so they are unit-tested without a running
// mff-core.
//
// Proteins picked from a library proteome are built INTO the shared library
// (one copy for every user, in the feature set of that proteome version) and
// only linked into the project's features/ folder; a protein that is already
// there is just linked. The user's own pasted sequences are built in the
// project's folder. See libraryPaths.js and provenance.js.
//
// One run is ONE Slurm job. Its script runs AlphaPulldown's
// create_individual_features.py once per protein, `parallel` proteins at a
// time (xargs -P), inside a single allocation sized for that many. A Slurm
// job array would let the scheduler place each protein separately, but the
// Slurm module's handling of arrays is not confirmed yet (requests/S1), so
// this is the documented fallback. Each protein appends one line to
// timings.tsv - index, length, seconds, exit code, status - never a name, so
// the file can feed the anonymised speed database as it stands.

const crypto = require('crypto');
const path = require('path');
const { STORE_KEY } = require('./libraryPaths');
const { formatFasta } = require('./fastaTools');
const { CAPTURE_SCRIPT } = require('./provenance');

const MAX_DAYS = 999;
const MEM_UNITS_TO_MB = { K: 1 / 1024, M: 1, G: 1024, T: 1024 * 1024 };
const TERMINAL_STATES = [
  'COMPLETED', 'FAILED', 'CANCELLED', 'TIMEOUT', 'NODE_FAIL', 'OUT_OF_MEMORY',
  'PREEMPTED', 'BOOT_FAIL', 'DEADLINE', 'REVOKED'
];

// Slurm may report "CANCELLED by 1234" or "CANCELLED+"; only the first word counts.
function isTerminalState(state) {
  if (typeof state !== 'string') return false;
  return TERMINAL_STATES.includes(state.trim().split(/[\s+]/)[0].toUpperCase());
}

// Slurm time limits: "D-HH[:MM[:SS]]", "HH:MM:SS", "MM:SS" or plain minutes.
function parseSlurmTime(text) {
  const withDays = /^(\d+)-(\d+)(?::(\d+))?(?::(\d+))?$/.exec(text);
  if (withDays) {
    const [, d, h, m = 0, s = 0] = withDays;
    return ((Number(d) * 24 + Number(h)) * 60 + Number(m)) * 60 + Number(s);
  }
  const plain = /^(\d+)(?::(\d+))?(?::(\d+))?$/.exec(text);
  if (!plain) return null;
  const parts = plain.slice(1).filter(p => p !== undefined).map(Number);
  if (parts.length === 1) return parts[0] * 60;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return (parts[0] * 60 + parts[1]) * 60 + parts[2];
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function formatSlurmTime(totalSeconds) {
  const capped = Math.min(Math.ceil(totalSeconds), MAX_DAYS * 86400 + 86399);
  const days = Math.floor(capped / 86400);
  const rest = capped % 86400;
  const clock = `${pad(Math.floor(rest / 3600))}:${pad(Math.floor((rest % 3600) / 60))}:${pad(rest % 60)}`;
  return days > 0 ? `${days}-${clock}` : clock;
}

// "64G" -> 65536. No unit means megabytes, as in sbatch.
function parseMemMB(text) {
  const match = /^(\d+)([KMGT]?)$/i.exec(text);
  if (!match) return null;
  return Math.ceil(Number(match[1]) * MEM_UNITS_TO_MB[(match[2] || 'M').toUpperCase()]);
}

// Long proteins need far more memory than the Setup value (a 1,340 residue
// protein used 66 to 77 GB in jackhmmer). From each length (residues) the job
// asks for at least this much (GB); Slurm then only starts it on a node that
// has it. The Setup value is the floor for shorter proteins.
const MEMORY_BY_LENGTH = [[1000, 160], [2000, 256], [3000, 384]];

// Which memory step a protein of this length is in (0 = the Setup value).
function memoryStep(length) {
  return MEMORY_BY_LENGTH.filter(([from]) => Number(length) >= from).length;
}

// Megabytes a job asks for when its longest protein has `longest` residues.
function memoryMBFor(setupMem, longest) {
  const base = parseMemMB(setupMem);
  const step = memoryStep(longest);
  return step === 0 ? base : Math.max(base, MEMORY_BY_LENGTH[step - 1][1] * 1024);
}

// settings: the caller's Setup values. toDo: proteins that will really be
// searched (the rest are skipped at once). The allocation holds `parallel`
// per-protein slots; its time limit is the per-protein limit times the number
// of rounds it takes to get through toDo proteins - a ceiling, not a guess.
function msaResources(settings, toDo) {
  const work = Math.max(1, toDo);
  const parallel = Math.max(1, Math.min(settings.msa_array_throttle, work));
  const rounds = Math.ceil(work / parallel);
  const memMB = parseMemMB(settings.msa_mem) * parallel;
  return {
    parallel,
    rounds,
    cpus: settings.msa_cpus_per_task * parallel,
    memMB,
    mem: `${memMB}M`,
    timeSeconds: parseSlurmTime(settings.msa_time) * rounds,
    time: formatSlurmTime(parseSlurmTime(settings.msa_time) * rounds)
  };
}

// Reasons a run cannot start yet, as sentences for the user.
function msaProblems(settings) {
  const problems = [];
  if (!settings.data_dir) problems.push('The genetic database folder is not set (MODULE_ALPHAPULLDOWN_GENETIC_DB_DIR in core\'s .env).');
  return problems;
}

// One entry per distinct protein name, in the order first seen. A name that
// carries two different sequences (say as bait and as candidate) cannot be
// searched once under one name, so it is reported instead.
function uniqueProteins(rows) {
  const byName = new Map();
  const conflicts = new Set();
  rows.forEach(r => {
    const known = byName.get(r.name);
    if (!known) {
      byName.set(r.name, { name: r.name, length: r.length, sequence: r.sequence, proteomeId: r.proteome_id ? Number(r.proteome_id) : null });
    } else if (known.sequence !== r.sequence) {
      conflicts.add(r.name);
    } else if (!known.proteomeId && r.proteome_id) {
      known.proteomeId = Number(r.proteome_id);
    }
  });
  return { proteins: [...byName.values()], conflicts: [...conflicts] };
}

// The files create_individual_features.py leaves for one protein: plain or
// xz-compressed AlphaFold 3 features. Used to tell which proteins are done.
const FEATURE_FILE = /^(.+)_af3_input\.json(\.xz)?$/;

function featureNameOf(fileName) {
  const match = FEATURE_FILE.exec(fileName);
  return match ? match[1] : null;
}

// timings.tsv -> [{ index, length, seconds, exit, status }]. Lines that do
// not parse are ignored; a protein listed twice (a retry) keeps its last line,
// except that a job which starts again and skips what it had made does not
// take that search's own line away.
// A job adds a 'running' line when it starts a protein; keepRunning keeps the
// ones with no later line. Newer lines also say when, where and in which job.
function parseTimings(text, { keepRunning = false } = {}) {
  const byIndex = new Map();
  String(text || '').split('\n').forEach(line => {
    const [index, length, seconds, exit, status, start, end, node, job] = line.split('\t');
    const row = { index: Number(index), length: Number(length), seconds: Number(seconds), exit: Number(exit), status };
    const valid = Number.isInteger(row.index) && row.index >= 1 && Number.isInteger(row.length) && row.length >= 1
      && Number.isInteger(row.seconds) && row.seconds >= 0 && Number.isInteger(row.exit)
      && ['ok', 'skipped', 'failed', 'oom', ...(keepRunning ? ['running'] : [])].includes(status);
    if (!valid) return;
    const whole = text2 => (/^\d{1,12}$/.test(text2 || '') ? Number(text2) : 0);
    if (start !== undefined) {
      Object.defineProperty(row, 'when', {
        value: { start: whole(start), end: whole(end), node: /^[\w.-]{1,100}$/.test(node || '') ? node : '', jobId: whole(job) },
        enumerable: false
      });
    }
    const earlier = byIndex.get(row.index);
    if (status === 'skipped' && earlier && earlier.status === 'ok') return;
    byIndex.set(row.index, row);
  });
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

// Every Slurm job that worked on a batch, whoever sent it: each line of
// timings.tsv says which job wrote it. [{ jobId, node, start, last, open }]:
// open lists the proteins this job began and never ended (it was cut off
// there) with the second each began, start the first second the job wrote
// anything, last the latest.
function parseAttempts(text) {
  const byJob = new Map();
  String(text || '').split('\n').forEach(line => {
    const [index, length, , exit, status, start, end, node, job] = line.split('\t');
    const whole = value => (/^\d{1,12}$/.test(value || '') ? Number(value) : 0);
    const jobId = whole(job);
    if (!jobId || !/^\d+$/.test(index || '') || !/^\d+$/.test(length || '') || !/^\d+$/.test(exit || '') || !['ok', 'skipped', 'failed', 'oom', 'running'].includes(status)) return;
    const got = byJob.get(jobId) || { jobId, node: '', start: 0, last: 0, running: new Map() };
    byJob.set(jobId, got);
    if (/^[\w.-]{1,100}$/.test(node || '')) got.node = node;
    const began = whole(start);
    const ended = whole(end);
    if (began && (!got.start || began < got.start)) got.start = began;
    got.last = Math.max(got.last, began, ended);
    if (status === 'running') got.running.set(Number(index), began);
    else got.running.delete(Number(index));
  });
  return [...byJob.values()].map(({ running, ...rest }) => ({ ...rest, open: [...running].map(([index, began]) => ({ index, began })) }));
}

function progressOf(timings) {
  const count = status => timings.filter(t => t.status === status).length;
  return { searched: count('ok'), skipped: count('skipped'), failed: count('failed') + count('oom') };
}

// Speed samples from a finished run: skipped proteins took no time and teach
// nothing. exit 137 (killed) is reported as 'oom', anything else non-zero as 'failed'.
function samplesFromTimings(timings, { method, hardware }) {
  return timings
    .filter(t => t.status !== 'skipped')
    .map(t => ({
      stage: 'msa',
      lenA: t.length,
      method,
      hardware,
      outcome: t.status,
      runSeconds: t.seconds
    }));
}

// Single-quoted for the shell. Newlines and NUL cannot be quoted safely.
function shellQuote(value) {
  const text = String(value);
  if (/[\n\r\0]/.test(text)) throw new Error('Refusing to put a control character into a script');
  return `'${text.replace(/'/g, '\'\\\'\'')}'`;
}

// Sets the software environment up in a shell that is not interactive, so
// nothing is taken for granted from a user's shell start-up files. Where the
// program (micromamba or conda) is: the site's setting when there is one, else
// what the job inherits or has on its PATH; failing that a throwaway shell is
// asked, silently and once, only for where it is. settings.mamba_exe and
// settings.mamba_root are the site's.
const MANAGERS = {
  micromamba: {
    program: 'MAMBA_EXE',
    variables: ['MAMBA_EXE', 'MAMBA_ROOT_PREFIX'],
    hook: 'eval "$("$MAMBA_EXE" shell hook --shell bash)"',
    advice: ' Tell whoever runs the server to set MODULE_ALPHAPULLDOWN_MAMBA_EXE and MODULE_ALPHAPULLDOWN_MAMBA_ROOT_PREFIX.'
  },
  conda: { program: 'CONDA_EXE', variables: ['CONDA_EXE'], hook: 'eval "$("$CONDA_EXE" shell.bash hook)"', advice: '' }
};

// A job that cannot set its environment up (a node that does not see the
// program or the shell setup for a moment) looks three times, 20 s apart, then
// stops with exit 7. It is never put back in the queue: whoever started it
// sends it again.
function activationLines(settings) {
  const name = settings.env_manager === 'conda' ? 'conda' : 'micromamba';
  const { program, variables, hook, advice } = MANAGERS[name];
  const site = name === 'micromamba' ? { MAMBA_EXE: settings.mamba_exe, MAMBA_ROOT_PREFIX: settings.mamba_root } : {};
  const question = `printf "${variables.map(v => `\\n@@${v} %s`).join('')}\\n" ${variables.map(v => `"\${${v}:-}"`).join(' ')}`;
  const wait = 'sleep "${AP_ENV_RETRY_SLEEP:-20}"';
  return [
    '# The software environment, set up here: the job has no interactive shell.',
    ...variables.map(v => (site[v] ? `${v}=${shellQuote(site[v])}` : `${v}="\${${v}:-}"`)),
    'for try in 1 2 3; do',
    `  [ -n "$${program}" ] || ${program}=$(type -P ${name} || true)`,
    `  if ${variables.map(v => `[ -z "$${v}" ]`).join(' || ')}; then`,
    `    found=$(timeout 60 bash -ic '${question}' < /dev/null 2> /dev/null || true)`,
    ...variables.map(v => `    [ -n "$${v}" ] || ${v}=$(printf '%s\\n' "$found" | sed -n 's/^@@${v} //p' | tail -n 1)`),
    '  fi',
    `  [ ! -x "$${program}" ] || break`,
    `  ${wait}`,
    'done',
    `if [ ! -x "$${program}" ]; then echo "Stopped before searching: ${name} was not found.${advice}" >&2; exit 7; fi`,
    ...variables.map(v => `[ -z "$${v}" ] || export ${v}`),
    // (activation scripts read variables that may not be set)
    'set +u',
    hook,
    'activated=0',
    'for try in 1 2 3; do',
    `  if ${name} activate ${settings.env_name}; then activated=1; break; fi`,
    `  ${wait}`,
    'done',
    `if [ "$activated" -ne 1 ]; then echo "Stopped before searching: the environment ${settings.env_name} could not be activated." >&2; exit 7; fi`,
    'set -u'
  ];
}

// The flags of one create_individual_features.py call. $i is the 1-based
// position of the protein in msa_input.fasta and $out the folder this protein
// is built into. --skip_existing leaves a finished protein alone;
// --compress_features writes <name>_af3_input.json.xz (AlphaPulldown reads it
// back transparently). AlphaFold 3's pipeline searches the local databases
// only - it has no MMseqs2 mode - and pdb_seqres sits in a subfolder here, so
// its path is passed explicitly.
function featuresArgs(settings, { redo }) {
  const args = [
    '--data_pipeline=alphafold3',
    '--fasta_paths=msa_input.fasta',
    '--output_dir="$dest"',
    `--data_dir=${shellQuote(settings.data_dir)}`,
    `--max_template_date=${settings.max_template_date}`,
    '--compress_features=True',
    '--seq_index="$i"'
  ];
  if (settings.pdb_seqres_path) args.push(`--pdb_seqres_database_path=${shellQuote(settings.pdb_seqres_path)}`);
  if (!redo) args.push('--skip_existing=True');
  return args;
}

// Shell lines that tell whether Slurm's memory limit killed something in this
// job: the job's own cgroup (v2 or v1) counts the kills. Nothing is counted
// when the job is not in a Slurm cgroup.
const OOM_HELPERS = [
  'jobcg() {',
  '  local rel',
  '  rel=$(sed -n \'s/^0:://p\' /proc/self/cgroup 2> /dev/null | head -n 1)',
  '  while [ -n "$rel" ] && [ "$rel" != "/" ]; do',
  '    case "${rel##*/}" in job_*) echo "/sys/fs/cgroup$rel"; return ;; esac',
  '    rel=${rel%/*}',
  '  done',
  '  rel=$(sed -n \'s/^[0-9]*:[^:]*memory[^:]*:\\(.*\\)$/\\1/p\' /proc/self/cgroup 2> /dev/null | head -n 1)',
  '  while [ -n "$rel" ] && [ "$rel" != "/" ]; do',
  '    case "${rel##*/}" in job_*) echo "/sys/fs/cgroup/memory$rel"; return ;; esac',
  '    rel=${rel%/*}',
  '  done',
  '}',
  'oom_kills() {',
  '  local dir n',
  '  dir=$(jobcg)',
  '  [ -n "$dir" ] || { echo 0; return; }',
  '  n=$(sed -n \'s/^oom_kill //p\' "$dir/memory.events" "$dir/memory.oom_control" 2> /dev/null | head -n 1)',
  '  echo "${n:-0}"',
  '}',
  // what to write in the protein's log when it failed: with what exit, the
  // memory asked for and used, and how each search program that failed ended
  // (137: killed, which is what running out of memory does). The node is in
  // timings.tsv.
  'facts() {',
  '  local dir peak ran',
  '  dir=$(jobcg)',
  '  peak=$(cat "$dir/memory.peak" "$dir/memory.max_usage_in_bytes" 2> /dev/null | head -n 1)',
  '  ran=$(sort -u "logs/$i.exit" 2> /dev/null | tr \'\\n\' \';\')',
  '  printf \'%s MB asked for%s.%s\' "${SLURM_MEM_PER_NODE:-?}" "$([ -n "$peak" ] && echo ", the job used up to $((peak / 1048576)) MB")" "${ran:+ Search programs: $ran}"',
  '}',
  'oom_note() {',
  '  printf \'Out of memory: the search was killed for lack of memory, at the %s MB this job asked for or because the node ran out first. %s\\n\' "${SLURM_MEM_PER_NODE:-?}" "$(facts)"',
  '}',
  'fail_note() {',
  '  printf \'Failed: exit %s, %s\\n\' "$code" "$(facts)"',
  '}',
  // a jackhmmer of this protein's own on the PATH, which says how it ended:
  // AlphaFold 3 reports a failed search without its exit status
  'mkdir -p logs && : > "logs/$i.exit"',
  'if real=$(command -v jackhmmer); then',
  '  mkdir -p "work/bin-$i" &&',
  '    printf \'%s\\n\' \'#!/bin/bash\' \'"$AP_JACKHMMER" "$@"\' \'c=$?\' \'db=${@: -1}\' \'[ "$c" -eq 0 ] || echo "jackhmmer exit $c on ${db##*/}" >> "$AP_EXITS"\' \'exit "$c"\' > "work/bin-$i/jackhmmer" &&',
  '    chmod 755 "work/bin-$i/jackhmmer" &&',
  '    export AP_JACKHMMER="$real" AP_EXITS="$PWD/logs/$i.exit" &&',
  '    PATH="$PWD/work/bin-$i:$PATH"',
  'fi'
];

// The script xargs calls once per protein ($1 = position in msa_input.fasta).
// It skips a protein whose features already exist (recorded as 'skipped'),
// times the search and appends one line to timings.tsv. A protein built into
// the shared library is never rebuilt - not even by "search again" - and is
// searched under a lock, so two users asking for the same protein at the same
// moment compute it once. Every protein ends up linked into the project's
// features folder. It exits non-zero when the search failed, so the job as a
// whole ends FAILED if any did.
// One claim for each sequence in the shared store, however many jobs of whatever run reach it at the same time: the
// job that makes the claim file `.locks/<stem>.claim` (written whole under another name, then linked into place, so
// it is made by one job only) searches; any other waits for its features, or for the claim to go stale (its job is
// no longer in Slurm), and then does not search a sequence that has its features. The sender looks at the same files.
const CLAIM_LINES = [
  '# One search for each sequence, ever: the claim file says which job has it.',
  'claim="$out/.locks/$stem.claim"',
  'claim_id() { local text; text=$(sed -n -e "1p" "$claim" 2> /dev/null) || return 0; set -- $text; case "${1:-}" in *[!0-9]*) ;; *) printf \'%s\' "${1:-}" ;; esac; }',
  'release_claim() { [ "$claimed" = 1 ] || return 0; [ "$(claim_id)" = "$job" ] && rm -f -- "$claim"; claimed=0; return 0; }',
  // live: Slurm still has the job; when Slurm cannot say, a claim younger than a job may run
  'claim_live() {',
  '  local id state answer age',
  '  id=$(claim_id)',
  '  [ -n "$id" ] && [ "$id" != "$job" ] || return 1',
  '  if command -v squeue > /dev/null 2>&1; then',
  '    if answer=$(squeue -h -j "$id" -o %T 2>&1); then',
  '      for state in $answer; do case "$state" in PENDING|RUNNING|COMPLETING|CONFIGURING|SUSPENDED|REQUEUED|RESIZING|STOPPED|SIGNALING) return 0 ;; esac; done',
  '      return 1',
  '    fi',
  '    case "$answer" in *[Ii]nvalid*) return 1 ;; esac',
  '  fi',
  '  age=$(( $(date +%s) - $(stat -c %Y -- "$claim" 2> /dev/null || echo 0) ))',
  '  [ "$age" -lt "$(( limit > 0 ? limit + 600 : 90000 ))" ]',
  '}',
  'make_claim() {',
  '  local part',
  '  part=$(mktemp "$out/.locks/.claim.$job.XXXXXXXX") || return 1',
  '  printf \'%s %s %s\\n\' "$job" "$node" "$(date +%s)" > "$part" && chmod 664 "$part" && ln -T -- "$part" "$claim" 2> /dev/null',
  '  local code=$?',
  '  rm -f -- "$part"',
  '  [ "$code" -eq 0 ] && claimed=1',
  '  return "$code"',
  '}',
  // a stale claim is taken over by one job at a time
  'take_over() {',
  '  local stale gate="$claim.takeover"',
  '  stale=$(claim_id)',
  '  [ -z "$(find "$gate" -maxdepth 0 -mmin +2 2> /dev/null)" ] || rmdir -- "$gate" 2> /dev/null',
  '  mkdir -- "$gate" 2> /dev/null || return 1',
  '  if [ "$(claim_id)" = "$stale" ]; then rm -f -- "$claim"; fi',
  '  make_claim',
  '  local code=$?',
  '  rmdir -- "$gate" 2> /dev/null',
  '  return "$code"',
  '}',
  'if [ "$out" != "$link" ] && [ -d "$out/.locks" ] && [ ! -L "$out/.locks" ]; then',
  '  waited=0',
  '  until make_claim; do',
  '    have && skipped',
  '    if ! claim_live; then take_over && break; fi',
  '    [ "$waited" -ne 0 ] || echo "Another job (${stem}: $(claim_id)) is searching this sequence: waiting for its features." >> "logs/$i.log"',
  '    sleep "${AP_CLAIM_WAIT:-20}"',
  '    waited=$((waited + ${AP_CLAIM_WAIT:-20}))',
  '    if [ "$limit" -gt 0 ] && [ "$waited" -gt "$((limit * 2))" ]; then',
  '      echo "The job that was searching this sequence did not finish in time, so nothing was done." >> "logs/$i.log"',
  '      now=$(date +%s)',
  '      note 0 1 failed "$now" "$now"',
  '      exit 1',
  '    fi',
  '  done',
  // it may have been finished while the claim was being made
  '  have && skipped',
  'fi',
  ''
];

// The record a job writes of how a protein's set was made (provenance/<sha256>.json in the store): the method, the
// time, the job and the run that made it, and the software and databases the store's environment.json recorded.
// Written whole, once, before the index record that says the store holds the protein.
function provenanceLines(origin) {
  const o = origin || {};
  const run = Number.isInteger(o.runId) && o.kind ? `,"run":{"kind":"${String(o.kind).replace(/[^\w-]/g, '')}","id":${o.runId}}` : '';
  const user = Number.isInteger(o.userId) ? o.userId : 'null';
  const method = String(o.method || 'jackhmmer').replace(/[^\w-]/g, '');
  return [
    'provenance_record() {',
    '  [ -d "$out/provenance" ] && mine "$out/provenance" || return 0',
    '  [ -e "$out/provenance/$1.json" ] && return 0',
    '  mkdir -p work',
    `  printf '{"schema":1,"method":"${method}","sha256":"%s","length":%s,"file":"%s","store":"%s","madeAt":"%s","madeBy":{"module":"alphapulldown","userId":${user},"slurmJobId":%s${run}}}\\n' "$1" "$len" "$2" "$(basename -- "$out")" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "\${SLURM_JOB_ID:-0}" > "work/prov-$i.json"`,
    '  py=$(command -v python || command -v python3)',
    // the software and databases are copied from the store's environment.json; without Python the record has none and readers take them from set.json
    '  if [ -n "$py" ] && [ -f "$out/environment.json" ]; then',
    '    "$py" - "$out/environment.json" "work/prov-$i.json" <<\'PROV\' 2> /dev/null || true',
    'import json, sys',
    'env = json.load(open(sys.argv[1]))',
    'rec = json.load(open(sys.argv[2]))',
    'rec["tool"] = {"name": rec["method"], "software": env.get("software") or {}}',
    'rec["databases"] = [d for d in (env.get("databases") or []) if d.get("role") is None]',
    'rec["fingerprint"] = env.get("msaFingerprint")',
    'json.dump(rec, open(sys.argv[2], "w"))',
    'PROV',
    '  fi',
    '  publish "work/prov-$i.json" "$out/provenance/$1.json"',
    '  rm -f -- "work/prov-$i.json"',
    '  return 0',
    '}'
  ];
}

function buildRunOneScript(settings, { featuresDir, redo, service = false, origin = null }) {
  const lines = [
    '#!/bin/bash',
    '# Searches one protein: $1 is its 1-based position in msa_input.fasta.',
    'i="$1"',
    'name=$(sed -n -e "$i p" msa_names.txt)',
    'len=$(sed -n -e "$i p" msa_lengths.txt)',
    'out=$(sed -n -e "$i p" msa_targets.txt)',
    // what the file is called where it is kept: in the shared store by its
    // sequence, elsewhere by the protein
    'stem=$(sed -n -e "$i p" msa_stems.txt 2>/dev/null)',
    '[ -n "$stem" ] || stem=$name',
    `link=${shellQuote(featuresDir)}`,
    `redo=${redo ? 1 : 0}`,
    // a real folder, never a link; for the service also one of its own account
    `mine() { [ -d "$1" ] && [ ! -L "$1" ]${service ? ' && [ -O "$1" ]' : ''}; }`,
    // one protein may not run longer than the time limit of one protein
    `limit=${parseSlurmTime(settings.msa_time) || 0}`,
    'node=$(hostname -s 2>/dev/null || echo unknown)',
    'job=${SLURM_JOB_ID:-0}',
    // one line per event: index length seconds exit status start end node job
    'note() { printf \'%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n\' "$i" "$len" "$1" "$2" "$3" "$4" "$5" "$node" "$job" >> timings.tsv; }',
    // Users' jobs add to a set together, so what they make is group-writable;
    // the precompute service's run folder is its own account's alone.
    `umask ${service ? '022' : '002'}`,
    '[ -z "$link" ] || mkdir -p "$link"',
    '',
    'have() { [ -e "$out/${stem}_af3_input.json.xz" ] || [ -e "$out/${stem}_af3_input.json" ]; }',
    'link_features() {',
    '  [ -z "$link" ] && return 0',
    '  [ "$out" = "$link" ] && return 0',
    '  for ext in json.xz json; do',
    '    [ -e "$out/${stem}_af3_input.$ext" ] && ln -sfn "$out/${stem}_af3_input.$ext" "$link/${name}_af3_input.$ext"',
    '  done',
    '  return 0',
    '}',
    ...provenanceLines(origin),
    'index_record() {',
    '  [ -s "index/$i.json" ] && mine "$out/index" || return 0',
    '  sha=$(sed -n -e "$i p" msa_sha.txt)',
    '  [ -e "$out/index/$sha.json" ] && return 0',
    '  provenance_record "$sha" "$1"',
    '  mkdir -p work && sed -e "s/@FILE@/$1/" "index/$i.json" > "work/index-$i.json" && publish "work/index-$i.json" "$out/index/$sha.json"',
    '  rm -f -- "work/index-$i.json"',
    '  return 0',
    '}',
    'skipped() {',
    '  link_features',
    // a job stopped between the features and their index record starts again
    ...(service ? [
      '  if [ -f "$out/${stem}_af3_input.json.xz" ] && [ -O "$out/${stem}_af3_input.json.xz" ] && mine "$out"; then index_record "${stem}_af3_input.json.xz"; fi'
    ] : []),
    '  now=$(date +%s)',
    '  note 0 0 skipped "$now" "$now"',
    '  exit 0',
    '}',
    // A shared file appears whole or not at all, and one that is there is
    // never replaced: written under a hidden name, then linked into place.
    'tmp=',
    'claimed=0',
    'release_claim() { :; }',
    // the claim on this sequence is let go however the job ends (a job killed outright leaves it, and it is taken over)
    'trap \'[ -z "$tmp" ] || rm -f -- "$tmp"; release_claim\' EXIT',
    'trap \'exit 143\' TERM INT HUP',
    'publish() {',
    '  tmp=$(mktemp "$(dirname -- "$2")/.new.$job.XXXXXXXX") || return 1',
    '  cp -- "$1" "$tmp" && chmod 644 "$tmp" || return 1',
    '  ln -T -- "$tmp" "$2" 2>/dev/null || [ -e "$2" ] || mv -n -T -- "$tmp" "$2"',
    '  rm -f -- "$tmp"',
    '  tmp=',
    '  [ -f "$2" ] && [ ! -L "$2" ]',
    '}',
    '',
    '# Others write into a shared set too: never through a link left there.',
    'if [ "$out" != "$link" ]; then',
    '  for path in "$out" "$out/.locks" "$out/.locks/$stem.lock" "$out/${stem}_af3_input.json.xz" "$out/${stem}_af3_input.json"; do',
    '    if [ -L "$path" ]; then',
    '      echo "A link is where a shared file belongs, so nothing was done." > "logs/$i.log"',
    '      now=$(date +%s)',
    '      note 0 1 failed "$now" "$now"',
    '      exit 1',
    '    fi',
    '  done',
    'fi',
    '',
    '# Shared features are never rebuilt; own features only when asked to.',
    'if [ "$out" != "$link" ] || [ "$redo" -eq 0 ]; then',
    '  have && skipped',
    'fi',
    '# A shared protein is searched in the run folder, then published whole.',
    'dest="$out"',
    'if [ "$out" != "$link" ]; then',
    // The service opens nothing in a folder that others write, lock files
    // included: at worst a protein is then searched twice and kept once.
    ...(service ? [] : [
      '  mkdir -p "$out/.locks"',
      '  if ! exec 9>>"$out/.locks/$stem.lock"; then',
      '    echo "Your account cannot write to the shared library, so nothing was done." > "logs/$i.log"',
      '    now=$(date +%s)',
      '    note 0 1 failed "$now" "$now"',
      '    exit 1',
      '  fi',
      '  flock 9',
      '  have && skipped'
    ]),
    '  dest="$PWD/work/$i"',
    '  rm -rf -- "$dest"',
    '  mkdir -p "$dest"',
    'fi',
    '',
    ...CLAIM_LINES,
    ...OOM_HELPERS,
    'kills=$(oom_kills)',
    'start=$(date +%s)',
    'note 0 0 running "$start" 0',
    `if [ "$limit" -gt 0 ]; then run=(timeout "$limit"); else run=(); fi`,
    // The search programs take as many threads as the job has CPUs (run_features.py), not their own fixed 8.
    'py=$(command -v python || command -v python3)',
    `"\${run[@]}" "$py" run_features.py create_individual_features.py ${featuresArgs(settings, { redo }).join(' ')} > "logs/$i.log" 2>&1`,
    'code=$?',
    // stopped from outside (put back in the queue, or cancelled): neither done
    // nor failed
    '[ "$code" -ne 143 ] || exit 143',
    'end=$(date +%s)',
    // a search program that Slurm's memory limit killed ends with an error of its own
    'if [ "$code" -ne 0 ] && [ "$code" -ne 137 ] && { [ "$(oom_kills)" -gt "$kills" ] || grep -qs "^jackhmmer exit 137 " "logs/$i.exit"; }; then code=137; fi',
    'if [ "$code" -eq 137 ]; then oom_note >> "logs/$i.log"; fi',
    'if [ "$code" -eq 0 ] && [ "$dest" != "$out" ] && ! mine "$out"; then',
    '  echo "The shared folder is no longer the one the search started with, so nothing was put there." >> "logs/$i.log"',
    '  code=1',
    'fi',
    'if [ "$code" -eq 0 ] && [ "$dest" != "$out" ]; then',
    '  made=',
    '  for ext in json.xz json; do',
    '    file="${name}_af3_input.$ext"',
    '    if [ -f "$dest/$file" ]; then',
    '      kept="${stem}_af3_input.$ext"',
    '      publish "$dest/$file" "$out/$kept" && made=$kept',
    '      break',
    '    fi',
    '  done',
    '  if [ -z "$made" ]; then',
    '    echo "The search ended but no feature file could be put into the shared library." >> "logs/$i.log"',
    '    code=1',
    '  else',
    '    index_record "$made"',
    '  fi',
    '  [ "$code" -eq 0 ] && rm -rf -- "$dest"',
    'fi',
    'if [ "$code" -ne 0 ] && [ "$code" -ne 137 ]; then fail_note >> "logs/$i.log"; fi',
    'status=ok',
    'if [ "$code" -eq 137 ]; then status=oom; elif [ "$code" -ne 0 ]; then status=failed; fi',
    '[ "$code" -eq 0 ] && link_features',
    'note "$((end - start))" "$code" "$status" "$start" "$end"',
    '[ "$code" -eq 0 ]',
    ''
  ];
  return lines.join('\n');
}

// AlphaPulldown's --keep_msas redoes the template search of a stored feature
// file, but as released (2.9.0) it asks AlphaFold 3 for a chain field that
// some AlphaFold 3 versions do not have. This runs the same program with the
// one function that rebuilds the chain passing only what the installed
// version has.
const REDO_TEMPLATES_SCRIPT = `from absl import app
from alphafold3.common import folding_input
from alphapulldown.scripts import create_individual_features as program

def without_templates(chain):
    if not isinstance(chain, folding_input.ProteinChain):
        return chain
    if chain.unpaired_msa is None or chain.paired_msa is None:
        return chain
    fields = {'id': chain.id, 'sequence': chain.sequence, 'ptms': chain.ptms,
              'paired_msa': chain.paired_msa, 'unpaired_msa': chain.unpaired_msa, 'templates': None}
    for name in ('residue_ids', 'description'):
        if hasattr(chain, name):
            fields[name] = getattr(chain, name)
    return folding_input.ProteinChain(**fields)

if not hasattr(program, '_af3_chain_without_templates'):
    raise SystemExit('This AlphaPulldown version cannot redo templates alone.')
program._af3_chain_without_templates = without_templates
app.run(program.main)
`;

// The script of one protein when only its templates are redone: the stored
// MSAs are kept (--keep_msas) and the new file replaces the
// old one in one step. Only for the precompute service, on files of its own
// account. since: seconds; a file written after that is already redone.
function buildTemplatesOneScript(settings, { since }) {
  const lines = [
    '#!/bin/bash',
    '# Redoes the templates of one protein: $1 is its 1-based position in msa_input.fasta.',
    'i="$1"',
    'name=$(sed -n -e "$i p" msa_names.txt)',
    'len=$(sed -n -e "$i p" msa_lengths.txt)',
    'out=$(sed -n -e "$i p" msa_targets.txt)',
    'stem=$(sed -n -e "$i p" msa_stems.txt 2>/dev/null)',
    '[ -n "$stem" ] || stem=$name',
    'file="${name}_af3_input.json.xz"',
    'kept="${stem}_af3_input.json.xz"',
    `since=${Math.floor(since)}`,
    'mine() { [ -d "$1" ] && [ ! -L "$1" ] && [ -O "$1" ]; }',
    `limit=${parseSlurmTime(settings.msa_time) || 0}`,
    'node=$(hostname -s 2>/dev/null || echo unknown)',
    'job=${SLURM_JOB_ID:-0}',
    'note() { printf \'%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n\' "$i" "$len" "$1" "$2" "$3" "$4" "$5" "$node" "$job" >> timings.tsv; }',
    'umask 022',
    'start=$(date +%s)',
    'tmp=',
    'trap \'[ -z "$tmp" ] || rm -f -- "$tmp"\' EXIT',
    'trap \'exit 143\' TERM INT HUP',
    'fail() { echo "$1" >> "logs/$i.log"; note 0 1 failed "$start" "$(date +%s)"; exit 1; }',
    ': > "logs/$i.log"',
    'mine "$out" || fail "The shared folder is not the one the module made, so nothing was done."',
    // (users' jobs add files to the shared folder, which is the service's own:
    // it may replace any of them)
    '{ [ -f "$out/$kept" ] && [ ! -L "$out/$kept" ]; } || fail "There is no feature file to redo."',
    'if [ "$(stat -c %Y -- "$out/$kept")" -ge "$since" ]; then note 0 0 skipped "$start" "$start"; exit 0; fi',
    'dest="$PWD/work/$i"',
    'rm -rf -- "$dest"',
    'mkdir -p "$dest"',
    'cp -- "$out/$kept" "$dest/$file" || fail "The old features could not be read."',
    'before=$(sha256sum < "$dest/$file")',
    ...OOM_HELPERS,
    'kills=$(oom_kills)',
    'note 0 0 running "$start" 0',
    `if [ "$limit" -gt 0 ]; then run=(timeout "$limit"); else run=(); fi`,
    // --skip_existing: should the stored file not be reusable, nothing is
    // searched again from scratch
    `"\${run[@]}" python redo_templates.py ${featuresArgs(settings, { redo: false }).join(' ')} --keep_msas=True >> "logs/$i.log" 2>&1`,
    'code=$?',
    // stopped from outside (put back in the queue, or cancelled): neither done
    // nor failed
    '[ "$code" -ne 143 ] || exit 143',
    'end=$(date +%s)',
    'if [ "$code" -ne 0 ] && [ "$code" -ne 137 ] && { [ "$(oom_kills)" -gt "$kills" ] || grep -qs "^jackhmmer exit 137 " "logs/$i.exit"; }; then code=137; fi',
    'if [ "$code" -eq 137 ]; then oom_note >> "logs/$i.log"; fi',
    'if [ "$code" -eq 0 ] && { [ ! -f "$dest/$file" ] || [ "$(sha256sum < "$dest/$file")" = "$before" ]; }; then',
    '  echo "The templates were not redone: the old features were kept." >> "logs/$i.log"',
    '  code=1',
    'fi',
    'if [ "$code" -eq 0 ]; then',
    '  if mine "$out" && tmp=$(mktemp "$out/.new.$job.XXXXXXXX") && cp -- "$dest/$file" "$tmp" && chmod 644 "$tmp" && mv -f -T -- "$tmp" "$out/$kept"; then',
    '    tmp=',
    '    rm -rf -- "$dest"',
    '  else',
    '    echo "The new features could not be put into the shared library; the old ones were kept." >> "logs/$i.log"',
    '    code=1',
    '  fi',
    'fi',
    'if [ "$code" -ne 0 ] && [ "$code" -ne 137 ]; then fail_note >> "logs/$i.log"; fi',
    'status=ok',
    'if [ "$code" -eq 137 ]; then status=oom; elif [ "$code" -ne 0 ]; then status=failed; fi',
    'note "$((end - start))" "$code" "$status" "$start" "$end"',
    '[ "$code" -eq 0 ]',
    ''
  ];
  return lines.join('\n');
}

// The one value in a script that no setting's pattern covers is the user's
// address from core. A line break in it would add a command to the script, so
// anything but one plain address is left out (the job then sends no mail).
const MAIL_ADDRESS = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+$/;

// What a shared set's index/ holds for one protein, under the SHA-256 of its
// upper-case sequence, so features can be found by sequence whoever made them
// (the same layout as the ABCFold module's sets). The job fills in the file's
// name.
function indexRecord(sequence) {
  const upper = sequence.toUpperCase();
  return { sha256: crypto.createHash('sha256').update(upper).digest('hex'), length: upper.length, sequence: upper, file: '@FILE@', templates: true, search: 'database' };
}

// slug: a single dash-separated token (sbatch splits directive values on
// whitespace). count: how many proteins msa_input.fasta holds.
function buildSubmitScript({ slug, settings, email, resources, count, service = false }) {
  const lines = [
    '#!/bin/bash',
    `#SBATCH --job-name=${slug}`,
    '#SBATCH --nodes=1',
    '#SBATCH --ntasks=1'
  ];
  if (settings.msa_partition) lines.push(`#SBATCH --partition=${settings.msa_partition}`);
  if (settings.msa_qos && /^[\w.,:=-]{1,60}$/.test(settings.msa_qos)) lines.push(`#SBATCH --qos=${settings.msa_qos}`);
  // never put back in the queue by Slurm (a lost node, a preemption): the job ends and its owner sends it again
  lines.push('#SBATCH --no-requeue');
  lines.push(
    `#SBATCH --cpus-per-task=${resources.cpus}`,
    `#SBATCH --mem=${resources.mem}`,
    `#SBATCH --time=${resources.time}`,
    '#SBATCH --output=slurm.out',
    '#SBATCH --error=slurm.err'
  );
  if (email && MAIL_ADDRESS.test(email)) {
    lines.push(`#SBATCH --mail-user=${email}`);
    if (settings.slurm_mail_type) lines.push(`#SBATCH --mail-type=${settings.slurm_mail_type}`);
  }
  lines.push(
    '',
    // No -e: one protein failing must not stop the others.
    'set -uo pipefail',
    '',
    ...activationLines(settings),
    '',
    `umask ${service ? '022' : '002'}`,
    'mkdir -p logs',
    ...(service ? [
      '# The precompute service builds only into folders the module itself made.',
      'for set in $(cat sets.txt); do',
      '  for dir in "$set" "$set/index" "$set/.locks"; do',
      '    if [ -L "$dir" ] || [ ! -d "$dir" ] || [ ! -O "$dir" ]; then echo "Stopped before searching: a shared folder is not the one the module made." >&2; exit 4; fi',
      '  done',
      'done',
      '# This job may be a second start (put back in the queue). Remove what an',
      '# earlier start left half made, and any such piece untouched for an hour.',
      'for set in $(cat sets.txt); do',
      '  find "$set" "$set/index" -maxdepth 1 -type f -user "$(id -u)" \\( -name ".new.${SLURM_JOB_ID:-0}.*" -o -name \'.new.*\' -mmin +60 \\) -delete 2> /dev/null || true',
      'done',
      'printf \'%s\\n\' "${SLURM_RESTART_COUNT:-0}" > restarts'
    ] : []),
    '# Record the software and databases this job really runs with, and check',
    '# them against the shared feature sets it builds into (stops on a mismatch).',
    `python capture_env.py environment.json ${shellQuote(settings.data_dir)} ${shellQuote(settings.pdb_seqres_path || '-')} $(cat sets.txt)`,
    'code=$?',
    'if [ "$code" -ne 0 ]; then echo "Stopped before searching: environment check failed (exit $code)." >&2; exit "$code"; fi',
    `echo "Searching ${count} proteins, ${resources.parallel} at a time"`,
    // (a run_one.sh killed by a signal would otherwise stop xargs, and with it
    // every protein still to be searched)
    `seq 1 ${count} | xargs -P ${resources.parallel} -n 1 bash -c 'bash ./run_one.sh "$1" || exit 1' run_one`,
    ...(service ? [
      '# xargs ends with 123 when some protein failed. Every one is recorded in',
      '# timings.tsv with its reason, and the others were searched all the same:',
      '# the batch itself has done its work and ends well.',
      'code=$?',
      '[ "$code" -ne 123 ] || code=0',
      'exit "$code"'
    ] : []),
    ''
  );
  return lines.join('\n');
}

// The script of ONE protein's job of a project's MSA run: `jobs/<index>/submit.sh` in the run's folder. The
// job starts in its own folder (where its slurm.out and slurm.err go), goes up to the run's folder and searches
// the protein at that position of msa_input.fasta with the run's run_one.sh. No mail: a run has a job for each protein.
function buildProteinScript({ slug, settings, resources, index }) {
  const lines = [
    '#!/bin/bash',
    `#SBATCH --job-name=${slug}`,
    '#SBATCH --nodes=1',
    '#SBATCH --ntasks=1'
  ];
  if (settings.msa_partition) lines.push(`#SBATCH --partition=${settings.msa_partition}`);
  if (settings.msa_qos && /^[\w.,:=-]{1,60}$/.test(settings.msa_qos)) lines.push(`#SBATCH --qos=${settings.msa_qos}`);
  lines.push(
    '#SBATCH --no-requeue',
    `#SBATCH --cpus-per-task=${resources.cpus}`,
    `#SBATCH --mem=${resources.mem}`,
    `#SBATCH --time=${resources.time}`,
    '#SBATCH --output=slurm.out',
    '#SBATCH --error=slurm.err',
    '#SBATCH --open-mode=append',
    '',
    'set -uo pipefail',
    '# this job lives in jobs/<position>/ of the run: the run\'s files are two folders up',
    'cd ../.. || exit 1',
    '',
    ...activationLines(settings),
    '',
    'umask 002',
    'mkdir -p logs',
    '# Record the software and databases this job really runs with, and check',
    '# them against the shared feature sets it builds into (stops on a mismatch).',
    `python capture_env.py environment.json ${shellQuote(settings.data_dir)} ${shellQuote(settings.pdb_seqres_path || '-')} $(cat sets.txt)`,
    'code=$?',
    'if [ "$code" -ne 0 ]; then echo "Stopped before searching: environment check failed (exit $code)." >&2; exit "$code"; fi',
    `bash ./run_one.sh ${Number(index)}`,
    ''
  );
  return lines.join('\n');
}

// Runs the installed create_individual_features.py with each search program held to its share of the job's CPUs (a quarter: four searches run at once). The installed
// AlphaPulldown fixes 8 threads (JACKHMMER_N_CPU and NHMMER_N_CPU in features/af3_pipeline.py; --cpu 8 written in
// alphafold3's hmmsearch call), and has no flag for it, so this changes them in memory before the script runs:
// the constants, and every `--cpu 8` of a program started. Nothing installed is changed.
const CPU_WRAPPER = `import os
import runpy
import shutil
import subprocess
import sys

cpus = os.environ.get("SLURM_CPUS_PER_TASK", "")
cpus = cpus if cpus.isdigit() and int(cpus) > 0 else "4"
# a protein is searched in 4 databases at the same time (bfd, uniref90, uniprot, mgnify): each search gets its share of the
# job's CPUs, at least 1, so the threads of all of them together do not outnumber the CPUs
cpus = str(max(1, int(cpus) // 4))


def fixed(args):
    if isinstance(args, (list, tuple)) and all(isinstance(a, (str, bytes, os.PathLike)) for a in args):
        out = list(args)
        for at, a in enumerate(out):
            if a in ("--cpu", "-cpu") and at + 1 < len(out) and str(out[at + 1]).isdigit():
                out[at + 1] = cpus
            elif isinstance(a, str) and a.startswith("--cpu=") and a[6:].isdigit():
                out[at] = "--cpu=" + cpus
        return out
    return args


class _Popen(subprocess.Popen):
    def __init__(self, args, *a, **k):
        super().__init__(fixed(args), *a, **k)


subprocess.Popen = _Popen
try:
    from alphapulldown.features import af3_pipeline
    for name in ("JACKHMMER_N_CPU", "NHMMER_N_CPU"):
        if hasattr(af3_pipeline, name):
            setattr(af3_pipeline, name, int(cpus))
except Exception as err:  # the programs' own --cpu is still held to the job's CPUs
    print("run_features.py: the pipeline's thread constants were not changed:", err, file=sys.stderr)

script = shutil.which(sys.argv[1]) or sys.argv[1]
with open(script, "rb") as handle:
    first = handle.readline()
if first.startswith(b"#!") and b"python" not in first:
    # not a Python script (a wrapper): it is run as it is
    os.execv(script, [script] + sys.argv[2:])
sys.argv = [script] + sys.argv[2:]
runpy.run_path(script, run_name="__main__")
`;

// Everything written into a run's folder, as { name: content }. A protein
// with an outDir is built into (and linked from) that shared feature set
// folder; the others are built in featuresDir itself.
// templatesSince: seconds; given, the jobs redo templates and nothing else.
// the same name msaStore.stemOf gives (that module reads this one)
const msaStem = sequence => `seq_${crypto.createHash('sha256').update(sequence.toUpperCase()).digest('hex').slice(0, 16)}`;

function buildRunFiles({ slug, settings, email, resources, proteins, featuresDir, redo, service = false, templatesSince = null, origin = null }) {
  const targets = proteins.map(p => p.outDir || featuresDir);
  const sets = [...new Set(targets.filter(t => t !== featuresDir))];
  // in the shared store a file is named by its sequence
  const stems = proteins.map(p => (p.outDir && p.sequence && STORE_KEY.test(path.basename(p.outDir)) ? msaStem(p.sequence) : p.name));
  // redone files keep their names, so a set's index needs nothing new
  const records = proteins.map(p => (p.outDir && p.sequence && !templatesSince ? indexRecord(p.sequence) : null));
  const index = {};
  records.forEach((record, i) => { if (record) index[`index/${i + 1}.json`] = `${JSON.stringify(record)}\n`; });
  return {
    ...index,
    'msa_sha.txt': records.map(r => `${r ? r.sha256 : '-'}\n`).join(''),
    'submit.sh': buildSubmitScript({ slug, settings, email, resources, count: proteins.length, service }),
    'run_one.sh': templatesSince ? buildTemplatesOneScript(settings, { since: templatesSince }) : buildRunOneScript(settings, { featuresDir, redo, service, origin }),
    ...(templatesSince ? { 'redo_templates.py': REDO_TEMPLATES_SCRIPT } : {}),
    'capture_env.py': CAPTURE_SCRIPT,
    'run_features.py': CPU_WRAPPER,
    'msa_input.fasta': formatFasta(proteins),
    'msa_names.txt': proteins.map(p => `${p.name}\n`).join(''),
    'msa_stems.txt': stems.map(t => `${t}\n`).join(''),
    'msa_lengths.txt': proteins.map(p => `${p.length}\n`).join(''),
    'msa_targets.txt': targets.map(t => `${t}\n`).join(''),
    'sets.txt': sets.map(t => `${t}\n`).join('')
  };
}

module.exports = {
  TERMINAL_STATES,
  isTerminalState,
  parseSlurmTime,
  formatSlurmTime,
  parseMemMB,
  memoryMBFor,
  memoryStep,
  MEMORY_BY_LENGTH,
  msaResources,
  msaProblems,
  uniqueProteins,
  parseTimings,
  parseAttempts,
  progressOf,
  samplesFromTimings,
  featureNameOf,
  activationLines,
  shellQuote,
  indexRecord,
  buildRunOneScript,
  buildSubmitScript,
  buildProteinScript,
  buildRunFiles
};
