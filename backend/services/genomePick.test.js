const test = require('node:test');
const assert = require('node:assert');
const { proteomeIds, sameStrain, pickProteome, noProteomeReason } = require('./genomePick');
const { methodsText } = require('./targetRules');

const entry = { accession: 'P0AEX9', organism: 'Escherichia coli (strain K12)', taxId: 83333, proteomes: [{ upid: 'UP000000318' }, { upid: 'UP000000625' }, { upid: 'UP000000625' }] };
const card = (upid, extra = {}) => ({ upid, isReference: false, taxId: 1, strain: '', proteinCount: 100, ...extra });

test('the ids of an entry are taken once each', () => {
  assert.deepStrictEqual(proteomeIds(entry), ['UP000000318', 'UP000000625']);
  assert.deepStrictEqual(proteomeIds({ proteomes: [] }), []);
});

test('a reference proteome is preferred over a strain match', () => {
  const picked = pickProteome(entry, [card('UP000000001', { strain: 'K12', taxId: 83333 }), card('UP000000002', { isReference: true })]);
  assert.strictEqual(picked.card.upid, 'UP000000002');
  assert.match(picked.reason, /among the 2 proteomes UniProt lists for P0AEX9 because it is a reference proteome/);
});

test('then the strain, then the taxon', () => {
  const byStrain = pickProteome(entry, [card('UP000000001', { taxId: 83333, strain: 'W3110' }), card('UP000000002', { strain: 'K12 / MG1655' })]);
  assert.strictEqual(byStrain.card.upid, 'UP000000002');
  assert.strictEqual(sameStrain(entry, { strain: 'W3110' }), false);
  const byTaxon = pickProteome(entry, [card('UP000000001', { proteinCount: 900 }), card('UP000000002', { taxId: 83333 })]);
  assert.strictEqual(byTaxon.card.upid, 'UP000000002');
});

test('an excluded or redundant proteome comes last, and no list means no genome', () => {
  const picked = pickProteome(entry, [card('UP000000001', { isReference: true, excluded: true }), card('UP000000002')]);
  assert.strictEqual(picked.card.upid, 'UP000000002');
  assert.strictEqual(pickProteome(entry, []).card, null);
  assert.match(noProteomeReason(entry), /no proteome for P0AEX9 \(Escherichia coli \(strain K12\)\).*by hand/);
});

test('the methods text says whether the genome came from an entry or was chosen by hand', () => {
  const base = { chains: [{ label: 'A', copies: 1, length: 9, origin: 'sequence' }] };
  const genome = { upid: 'UP000000625', organism: 'E. coli', taxId: 83333 };
  assert.match(methodsText({ ...base, genome: { ...genome, via: 'chain', fromAccession: 'P0AEX9' } }), /taken from the proteome cross-reference of UniProt entry P0AEX9: UniProt proteome UP000000625/);
  const byHand = methodsText({ ...base, genome: { ...genome, via: 'search', insteadOf: { upid: 'UP000000318', accession: 'P0AEX9' }, changedFrom: 'UP000000318', chosenAt: '2026-12-04T10:00:00Z' } });
  assert.match(byHand, /chosen by the user as the UniProt proteome UP000000625 .*in place of UP000000318/);
  assert.match(byHand, /replaced the genome recorded before, UP000000318, on 04\/12\/2026/);
});
