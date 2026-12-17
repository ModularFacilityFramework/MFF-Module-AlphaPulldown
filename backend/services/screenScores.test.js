const test = require('node:test');
const assert = require('node:assert');
const { chainsOfCif, matchChains, expectedChains, scoreFold } = require('./screenScores');

// how many residues each chain has, in the order the chains first appear
function chainLengths(tokenChainIds) {
  const order = [];
  const counts = new Map();
  for (const id of tokenChainIds || []) {
    if (!counts.has(id)) { counts.set(id, 0); order.push(id); }
    counts.set(id, counts.get(id) + 1);
  }
  return order.map(id => ({ id, length: counts.get(id) }));
}

// bait OmpF x2 (3 residues each) + candidate P (2 residues): chains A, B, C
const foldChains = [{ name: 'OmpF', copies: 2, length: 3, role: 'bait' }, { name: 'P', copies: 1, length: 2, role: 'candidate' }];
const tokens = ['A', 'A', 'A', 'B', 'B', 'B', 'C', 'C'];
const summary = {
  iptm: 0.71, ptm: 0.8, ranking_score: 0.75, has_clash: 0.0, fraction_disordered: 0.1,
  chain_pair_iptm: [[0.9, 0.8, 0.5], [0.8, 0.9, 0.7], [0.6, 0.7, 0.9]],
  chain_pair_pae_min: [[1, 2, 6], [2, 1, 4], [6, 4, 1]]
};

test('the expected chains repeat each copy', () => {
  assert.deepStrictEqual(expectedChains(foldChains).map(c => c.name), ['OmpF', 'OmpF', 'P']);
});

test('chains are matched in file order when the lengths agree', () => {
  const m = matchChains(expectedChains(foldChains), chainLengths(tokens));
  assert.strictEqual(m.ok, true);
  assert.strictEqual(m.inOrder, true);
  assert.deepStrictEqual(m.chains.map(c => c.id), ['A', 'B', 'C']);
});

test('chains are matched by length when the file lists them in another order', () => {
  const swapped = ['A', 'A', 'B', 'B', 'B', 'C', 'C', 'C'];
  const m = matchChains(expectedChains(foldChains), chainLengths(swapped));
  assert.strictEqual(m.ok, true);
  assert.strictEqual(m.inOrder, false);
  assert.deepStrictEqual(m.chains.map(c => [c.name, c.id]), [['P', 'A'], ['OmpF', 'B'], ['OmpF', 'C']]);
});

test('a file that does not fit the fold is not matched', () => {
  assert.strictEqual(matchChains(expectedChains(foldChains), chainLengths(['A', 'A', 'B'])).ok, false);
  assert.strictEqual(matchChains(expectedChains(foldChains), chainLengths(['A', 'A', 'B', 'B', 'C', 'C', 'C', 'C'])).ok, false);
});

test('interface scores are over the bait-candidate chain pairs only', () => {
  const r = scoreFold({ summary, observed: chainLengths(tokens), foldChains });
  assert.strictEqual(r.iptm, 0.71);
  assert.strictEqual(r.hasClash, false);
  assert.strictEqual(r.chainsMatched, true);
  assert.strictEqual(r.interfaces, 2);
  // A-C: (0.5+0.6)/2 = 0.55, B-C: (0.7+0.7)/2 = 0.7
  assert.ok(Math.abs(r.interfaceIptmBest - 0.7) < 1e-9);
  assert.ok(Math.abs(r.interfaceIptmMean - 0.625) < 1e-9);
  assert.strictEqual(r.interfacePaeMinBest, 4);
});

test('the whole-complex numbers are kept when the interface cannot be worked out', () => {
  const r = scoreFold({ summary, observed: [], foldChains });
  assert.strictEqual(r.iptm, 0.71);
  assert.strictEqual(r.chainsMatched, false);
  assert.strictEqual(r.interfaceIptmBest, null);
});

test('a missing or odd summary gives empty numbers, not an error', () => {
  const r = scoreFold({ summary: { iptm: 'x', chain_pair_iptm: [[1]] }, observed: chainLengths(tokens), foldChains });
  assert.strictEqual(r.iptm, null);
  assert.strictEqual(r.chainsMatched, false);
  assert.strictEqual(scoreFold({ summary: null, foldChains }).rankingScore, null);
});

test('the chains of a model come from its atom records', () => {
  const cif = [
    'data_x', 'loop_', '_atom_site.group_PDB', '_atom_site.label_atom_id', '_atom_site.label_asym_id', '_atom_site.label_seq_id', '_atom_site.Cartn_x',
    'ATOM N A 1 0.0', 'ATOM CA A 1 0.0', 'ATOM N A 2 0.0',
    'ATOM N B 1 0.0', 'ATOM N B 2 0.0', 'ATOM N B 3 0.0',
    'HETATM ZN C . 0.0', '#', 'loop_', '_other.x', 'foo'
  ].join('\n');
  assert.deepStrictEqual(chainsOfCif(cif), [{ id: 'A', length: 2 }, { id: 'B', length: 3 }, { id: 'C', length: 0 }]);
  assert.deepStrictEqual(chainsOfCif('nothing here'), []);
});
