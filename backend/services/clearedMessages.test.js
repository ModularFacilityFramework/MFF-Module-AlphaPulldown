// A cleared line of the Precompute progress table stays hidden until something new happens to it.
const test = require('node:test');
const assert = require('node:assert');
const cleared = require('./clearedMessages');

// A stand-in for the table: rows by run, kind and key.
function fakeConn() {
  const rows = new Map();
  return {
    rows,
    query: async (sql, values) => {
      if (sql.startsWith('SELECT')) {
        return [...rows.values()].filter(r => r.run_id === values[0]);
      }
      const [run_id, kind, reason_key, reason, seen, cleared_by] = values;
      rows.set(`${run_id}/${kind}/${reason_key}`, { run_id, kind, reason_key, reason, seen, cleared_by });
      return [];
    }
  };
}

const messages = (over = {}) => ({
  failures: [{ reason: 'Out of memory', count: 3 }, { reason: 'RuntimeError: x', count: 2 }],
  preemption: { count: 4, last: '2026-12-22T10:00:00Z', lostSeconds: 60 },
  problem: 'Terminated',
  problemCount: 1,
  ...over
});

test('each line has its own clear: clearing one leaves the others', async () => {
  const conn = fakeConn();
  assert.strictEqual(await cleared.clear(conn, 6, 1, { kind: 'failure', reason: 'Out of memory' }, messages()), true);
  const now = cleared.apply(await cleared.load(conn, 6), messages());
  assert.deepStrictEqual(now.failures.map(g => g.reason), ['RuntimeError: x']);
  assert.strictEqual(now.preemption.cleared, false);
  assert.strictEqual(now.problem, 'Terminated');
  await cleared.clear(conn, 6, 2, { kind: 'preemption' }, messages());
  await cleared.clear(conn, 6, 2, { kind: 'problem' }, messages());
  const all = cleared.apply(await cleared.load(conn, 6), messages());
  assert.strictEqual(all.preemption.cleared, true);
  assert.strictEqual(all.problem, '');
  // the counts themselves are not changed
  assert.strictEqual(all.preemption.count, 4);
  // another run is not touched
  assert.strictEqual(cleared.apply(await cleared.load(conn, 7), messages()).failures.length, 2);
});

test('a line comes back when something new happened after it was cleared', async () => {
  const conn = fakeConn();
  for (const kind of ['preemption', 'problem']) await cleared.clear(conn, 6, 1, { kind }, messages());
  await cleared.clear(conn, 6, 1, { kind: 'failure', reason: 'Out of memory' }, messages());
  const more = messages({
    failures: [{ reason: 'Out of memory', count: 4 }], preemption: { count: 5 }, problem: 'Terminated', problemCount: 2
  });
  const shown = cleared.apply(await cleared.load(conn, 6), more);
  assert.deepStrictEqual(shown.failures, [{ reason: 'Out of memory', count: 4 }]);
  assert.strictEqual(shown.preemption.cleared, false);
  assert.strictEqual(shown.problem, 'Terminated');
  // a different Slurm message is shown too
  assert.strictEqual(cleared.apply(await cleared.load(conn, 6), messages({ problem: 'Node failure' })).problem, 'Node failure');
  // clearing again hides what is there now
  await cleared.clear(conn, 6, 1, { kind: 'failure', reason: 'Out of memory' }, more);
  assert.deepStrictEqual(cleared.apply(await cleared.load(conn, 6), more).failures, []);
});

test('a line that is not there cannot be cleared, and an unknown kind is refused', async () => {
  const conn = fakeConn();
  assert.strictEqual(await cleared.clear(conn, 6, 1, { kind: 'failure', reason: 'Nothing like this' }, messages()), false);
  assert.strictEqual(await cleared.clear(conn, 6, 1, { kind: 'preemption' }, messages({ preemption: { count: 0 } })), false);
  assert.strictEqual(await cleared.clear(conn, 6, 1, { kind: 'problem' }, messages({ problem: '' })), false);
  assert.strictEqual(await cleared.clear(conn, 6, 1, { kind: 'delete' }, messages()), false);
  assert.strictEqual(conn.rows.size, 0);
});
