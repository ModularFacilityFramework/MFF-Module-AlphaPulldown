const test = require('node:test');
const assert = require('node:assert');
const rules = require('./targetRules');
const items = require('./projectItems');

// The papers call the protein of interest the bait and the proteins screened
// against it the candidates; the code still says "target" (see the README).
test('what people read says bait, not target', () => {
  assert.match(items.describeItem(items.ITEM_TYPES.target, 1, { name: 'X', status: 'draft' }).title, /^Bait: X$/);
  assert.match(rules.CHIMERA_WARNING, /bait/);
  const text = rules.methodsText({ chains: [{ label: 'A', copies: 1, origin: 'upload', accession: null }], genome: null, chimera: null, model: null, confirmedAt: null });
  assert.match(text, /^The bait was defined/);
  assert.doesNotMatch(text + rules.CHIMERA_WARNING + rules.confirmProblems({ chains: [{}], genome: null }).join(' '), /\btarget\b/i);
  assert.match(rules.confirmProblems({ chains: [{}], genome: null }).join(' '), /bait comes from/);
});
