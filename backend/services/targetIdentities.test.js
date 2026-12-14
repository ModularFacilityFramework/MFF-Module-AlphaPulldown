const test = require('node:test');
const assert = require('node:assert');
const service = require('./targetService');

const uniprotChain = { target_id: 1, position: 1, origin: 'uniprot', accession: 'P0A7B8', uniprot_json: JSON.stringify({ gene: 'hslV', name: 'ATP-dependent protease subunit HslV', organism: 'Escherichia coli (strain K12)', entry: 'HSLV_ECOLI' }), validation_status: 'matched', validation_json: '{}' };
const pastedChain = { target_id: 1, position: 2, origin: 'sequence', accession: null, uniprot_json: null, validation_status: 'matched', validation_json: JSON.stringify({ match: { accession: 'P0A6H5', gene: 'hslU', description: 'ATP-dependent protease ATPase subunit HslU', entry: 'HSLU_ECOLI' } }) };

test('a bait shows what its chains are, from what was stored', () => {
  const found = service.identitiesOf([pastedChain, uniprotChain], 'Escherichia coli (strain K12)');
  assert.deepStrictEqual(found.map(p => [p.accession, p.gene, p.protein, p.organism]), [
    ['P0A7B8', 'hslV', 'ATP-dependent protease subunit HslV', 'Escherichia coli (strain K12)'],
    ['P0A6H5', 'hslU', 'ATP-dependent protease ATPase subunit HslU', 'Escherichia coli (strain K12)']
  ]);
});

test('an unrecognised or unchecked sequence adds nothing, and a repeated protein is shown once', () => {
  const unmatched = { target_id: 1, position: 3, origin: 'sequence', accession: null, uniprot_json: null, validation_status: 'not_matched', validation_json: '{}' };
  const twice = { ...uniprotChain, position: 4 };
  assert.deepStrictEqual(service.identitiesOf([unmatched], 'x'), []);
  assert.strictEqual(service.identitiesOf([uniprotChain, twice], 'x').length, 1);
});

test('the list of targets carries them without asking anybody else', async () => {
  const conn = {
    query: async sql => {
      if (/FROM alphapulldown_target_chains WHERE target_id IN/.test(sql)) return [uniprotChain];
      return [{ id: 1, name: 'HslV', status: 'confirmed', genome_organism: 'Escherichia coli', genome_upid: 'UP000000625', genome_json: '{}', chain_count: 1 }];
    }
  };
  const [target] = await service.listTargets(conn, 't.project_id IN (?)', [1]);
  assert.strictEqual(target.proteins[0].accession, 'P0A7B8');
});
