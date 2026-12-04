const test = require('node:test');
const assert = require('node:assert');
const { SUGGESTED, EMBL_MODELS, hasEmblFeatures } = require('./suggestedProteomes');
const { UPID } = require('./uniprotClient');

test('the two suggested groups: the facility list and EMBL\'s 16 model organisms', () => {
  assert.strictEqual(SUGGESTED.length, 7);
  assert.strictEqual(EMBL_MODELS.length, 16);
  for (const group of [SUGGESTED, EMBL_MODELS]) {
    assert.ok(group.every(s => UPID.test(s.upid) && s.name));
    assert.strictEqual(new Set(group.map(s => s.upid)).size, group.length);
  }
});

test('E. coli K12 is in both; only EMBL\'s organisms are flagged', () => {
  const shared = SUGGESTED.filter(s => EMBL_MODELS.some(e => e.upid === s.upid)).map(s => s.upid);
  assert.deepStrictEqual(shared, ['UP000000625']);
  assert.strictEqual(hasEmblFeatures('UP000005640'), true);
  assert.strictEqual(hasEmblFeatures('UP000001584'), false);
});
