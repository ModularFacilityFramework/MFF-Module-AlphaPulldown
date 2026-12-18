const test = require('node:test');
const assert = require('node:assert');
const failure = require('./failureReason');

test('the complaint of a log is its last error line, not the stack under it', () => {
  const log = ['Loading databases', 'Traceback (most recent call last):', '  File "run.py", line 4, in <module>', 'MemoryError: unable to allocate 4 GiB', ''].join('\n');
  assert.strictEqual(failure.lastErrorLine(log), 'MemoryError: unable to allocate 4 GiB');
  assert.strictEqual(failure.lastErrorLine('slurmstepd: error: Detected 1 oom_kill event in StepId=9.batch\nbye'), 'slurmstepd: error: Detected 1 oom_kill event in StepId=9.batch');
});

test('a log with no complaint gives its last line, an empty log gives nothing, a long line is cut', () => {
  assert.strictEqual(failure.lastErrorLine('step 1\nstep 2'), 'step 2');
  assert.strictEqual(failure.lastErrorLine(''), '');
  assert.strictEqual(failure.lastErrorLine(null), '');
  assert.ok(failure.lastErrorLine(`Error: ${'x'.repeat(900)}`).length <= 300);
});

test('what Slurm says is read under any of the usual names, and who cancelled it from the state', () => {
  assert.deepStrictEqual(failure.fromStatus({ state: 'CANCELLED by 1234', exit_code: '0:15', Reason: 'None', nodes: 'n7' }),
    { exitCode: '0:15', outOfMemoryStep: false, slurmReason: 'None', elapsedSeconds: null, node: 'n7', by: '1234', endedAt: null });
  assert.deepStrictEqual(failure.fromStatus(null), { exitCode: null, outOfMemoryStep: false, slurmReason: null, elapsedSeconds: null, node: null, by: null, endedAt: null });
  const full = failure.fromStatus({ state: 'FAILED', exitCode: 137, exitSignal: 9, endedAt: 1766000900, elapsedSeconds: 800, nodes: 'n3', cancelledBy: null, stepStates: ['COMPLETED', 'OUT_OF_MEMORY'] });
  assert.deepStrictEqual([full.exitCode, full.outOfMemoryStep, full.elapsedSeconds, full.node, full.endedAt], ['137 (signal 9)', true, 800, 'n3', new Date(1766000900 * 1000).toISOString()]);
});

test('the record for the screen joins the log line, Slurm and the stored node', () => {
  const out = failure.describe({ state: 'FAILED', log: 'ERROR: no space left on device', status: { exitCode: '1:0' }, endedAt: '2026-12-18T10:00:00Z', node: 'n2' });
  assert.deepStrictEqual(out, { state: 'FAILED', reason: 'ERROR: no space left on device', exitCode: '1:0', outOfMemoryStep: false, elapsedSeconds: null, slurmReason: null, node: 'n2', by: null, endedAt: '2026-12-18T10:00:00Z' });
});

test('only a state that ended badly counts as a failure', () => {
  for (const s of ['FAILED', 'TIMEOUT', 'OUT_OF_MEMORY', 'NODE_FAIL', 'PREEMPTED', 'CANCELLED by 12', 'BOOT_FAIL']) assert.ok(failure.isBad(s), s);
  for (const s of ['COMPLETED', 'RUNNING', 'PENDING', 'PREPARING', '', null]) assert.ok(!failure.isBad(s), String(s));
});

test('failed proteins are grouped by what they said, the commonest first', () => {
  const failed = [
    { status: 'failed', exit: 1, error: 'ERROR: no space left on device' },
    { status: 'oom', exit: 137, error: '' },
    { status: 'failed', exit: 1, error: 'x\nERROR: no space left on device' },
    { status: 'failed', exit: 2, error: '' }
  ];
  assert.deepStrictEqual(failure.groupFailures(failed), [
    { reason: 'ERROR: no space left on device', count: 2, status: 'failed' },
    { reason: 'Out of memory: the search was killed for lack of memory.', count: 1, status: 'oom' },
    { reason: 'Failed (exit 2)', count: 1, status: 'failed' }
  ]);
  assert.deepStrictEqual(failure.groupFailures(null), []);
});
