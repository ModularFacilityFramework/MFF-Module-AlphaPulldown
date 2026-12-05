const test = require('node:test');
const assert = require('node:assert');
const { pageGate } = require('./pageGate');

// A user with no staff role and no role granted for the page.
async function call(options, delegatedFrom) {
  const coreApi = { pool: { getConnection: async () => ({ query: async () => [], release() {} }) } };
  const [own] = pageGate(coreApi, 'databases', { core: false, ...options });
  let outcome;
  const res = { status: code => ({ json: () => { outcome = code; } }) };
  await own({ user: { roles: ['user'] }, delegatedFrom }, res, () => { outcome = 'passed'; });
  return outcome;
}

test('a named caller module decides access by its own page right', async () => {
  const options = { callers: ['abcfold'] };
  assert.strictEqual(await call(options, 'abcfold'), 'passed');
  assert.strictEqual(await call(options, undefined), 403, 'the same user directly');
  assert.strictEqual(await call(options, 'another'), 403);
  assert.strictEqual(await call({}, 'abcfold'), 403, 'a page that names no caller');
});
