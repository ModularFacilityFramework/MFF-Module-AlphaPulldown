const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// The screen's helper is an ES module with no imports: load its source as it
// is, without the export keywords.
function reloadHold() {
  const source = fs.readFileSync(path.join(__dirname, '../../frontend/utils/reloadHold.js'), 'utf8').replace(/^export /gm, '');
  // eslint-disable-next-line no-new-func
  return new Function(`${source}\nreturn { tooBigForPageState, holdReloadWhile };`)();
}

test('a draft is too big when its bytes pass what page state keeps', () => {
  const { tooBigForPageState } = reloadHold();
  assert.strictEqual(tooBigForPageState({ base: '', value: 'M'.repeat(1000) }), false);
  assert.strictEqual(tooBigForPageState({ base: '', value: 'M'.repeat(70000) }), true);
  // bytes, not characters
  assert.strictEqual(tooBigForPageState('é'.repeat(40000)), true);
});

test('the reload is held only while asked, and released by what is returned', () => {
  const { holdReloadWhile } = reloadHold();
  const log = [];
  const core = {
    holdReload: reason => {
      log.push(`hold ${reason}`);
      return () => log.push('release');
    }
  };
  assert.strictEqual(holdReloadWhile(core, false, 'why'), undefined);
  assert.deepStrictEqual(log, []);
  holdReloadWhile(core, true, 'why')();
  assert.deepStrictEqual(log, ['hold why', 'release']);
});

test('an older core without holds is left alone', () => {
  const { holdReloadWhile } = reloadHold();
  assert.strictEqual(holdReloadWhile({}, true, 'why'), undefined);
  assert.strictEqual(holdReloadWhile(null, true, 'why'), undefined);
});
