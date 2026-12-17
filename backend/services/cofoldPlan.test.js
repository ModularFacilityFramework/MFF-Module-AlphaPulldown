const test = require('node:test');
const assert = require('node:assert');
const plan = require('./cofoldPlan');

test('states fall into the progress groups', () => {
  const groups = { QUEUED: 'queued', SUBMITTING: 'running', PENDING: 'running', RUNNING: 'running', COMPLETED: 'done', FAILED: 'failed', TIMEOUT: 'failed', OUT_OF_MEMORY: 'failed', SUBMIT_FAILED: 'failed', 'CANCELLED by 5': 'cancelled' };
  Object.entries(groups).forEach(([state, group]) => assert.strictEqual(plan.stateGroup(state), group, state));
});

test('a list of lengths describes itself like the stats numbers do', () => {
  const d = plan.describeLengths([300, 100, 200]);
  assert.deepStrictEqual([d.count, d.min, d.max, d.total, d.atMost(150), d.atMost(300), d.atMost(50)], [3, 100, 300, 600, 1, 3, 0]);
  assert.strictEqual(plan.describeLengths([]), null);
});
