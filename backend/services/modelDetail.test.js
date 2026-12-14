// What the page takes from ABCFold's answers about a modelling job: the models
// with their numbers, which files may be fetched, the end of a log, and the
// backbone drawn from a model file.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const detail = require('./modelDetail');

const answer = {
  engines: [
    {
      engine: 'alphafold3', rankingScoreName: 'ranking_score', best: { seed: 1, sample: 0, modelFile: 'output/seed-1_sample-0/model.cif' },
      models: [
        { seed: 1, sample: 0, modelFile: 'output/seed-1_sample-0/model.cif', iptm: 0.81, ptm: 0.9, rankingScore: 0.85, clash: false, plddt: 88.2, chains: ['A', 'B'], chainPlddt: { A: 90, B: 80 }, chainPairIptm: [[0.9, 0.7], [0.82, 0.8]] },
        { seed: 1, sample: 1, modelFile: '../../etc/passwd', iptm: 0.5, chainPairIptm: null },
        { seed: 2, sample: 0, modelFile: null, iptm: null }
      ]
    }
  ]
};
const chains = [{ name: 'bait', copies: 1, role: 'bait' }, { name: 'cand', copies: 1, role: 'candidate' }];

test('the models of a job come with their numbers and the interface ipTM of the bait and the candidate', () => {
  const [af3] = detail.describeModels(answer, chains);
  assert.strictEqual(af3.engine, 'alphafold3');
  assert.strictEqual(af3.models.length, 3);
  assert.strictEqual(af3.models[0].best, true);
  assert.strictEqual(af3.models[0].interfaceIptm, 0.82);
  assert.deepStrictEqual(af3.models[0].chainPlddt, { A: 90, B: 80 });
  assert.strictEqual(af3.models[1].best, false);
  assert.strictEqual(af3.models[1].interfaceIptm, null);
  assert.deepStrictEqual(detail.describeModels({}, chains), []);
});

test('only a file name ABCFold gave for the job, made of plain parts, can be fetched', () => {
  assert.deepStrictEqual([...detail.modelFilesOf(answer)], ['output/seed-1_sample-0/model.cif']);
  assert.strictEqual(detail.describeModels(answer, chains)[0].models[1].file, null);
  for (const bad of ['', '/etc/passwd', 'a/../b', '..', 'a//b', 'a b', 'a\\b', null, 5]) assert.strictEqual(detail.safeFile(bad), false, String(bad));
  assert.strictEqual(detail.safeFile('slurm.out'), true);
});

test('a long log is cut to its end, from the start of a whole character', () => {
  const small = detail.tail(Buffer.from('hello'), 100);
  assert.deepStrictEqual(small, { text: 'hello', truncated: false });
  const text = `${'é'.repeat(50)}end`;
  const cut = detail.tail(Buffer.from(text, 'utf8'), 21);
  assert.strictEqual(cut.truncated, true);
  assert.ok(cut.text.endsWith('end'));
  assert.ok(!cut.text.includes('�'));
});

async function trace() {
  const source = fs.readFileSync(path.join(__dirname, '../../frontend/utils/structureTrace.js'), 'utf8');
  return import(`data:text/javascript,${encodeURIComponent(source)}`);
}

test('the backbone is read from mmCIF text, one point per residue, chain by chain', async () => {
  const { parseBackbone, band, project } = await trace();
  const cif = [
    'data_x', 'loop_', '_atom_site.group_PDB', '_atom_site.label_atom_id', '_atom_site.label_asym_id', '_atom_site.Cartn_x', '_atom_site.Cartn_y', '_atom_site.Cartn_z', '_atom_site.B_iso_or_equiv', '_atom_site.pdbx_PDB_model_num',
    'ATOM N A 0.0 0.0 0.0 91.0 1', 'ATOM CA A 1.0 0.0 0.0 91.5 1', 'ATOM CA A 4.8 0.0 0.0 72.0 1', 'ATOM CA B 0.0 9.0 0.0 40.0 1', 'ATOM CA B 9.0 9.0 9.0 40.0 2', '#'
  ].join('\n');
  const chains = parseBackbone(cif);
  assert.deepStrictEqual(chains.map(c => [c.id, c.points.length]), [['A', 2], ['B', 1]]);
  assert.strictEqual(chains[0].points[1].b, 72);
  assert.strictEqual(band(91.5), 'veryHigh');
  assert.strictEqual(band(72), 'high');
  assert.strictEqual(band(55), 'low');
  assert.strictEqual(band(10), 'veryLow');
  assert.strictEqual(band(null), 'none');
  const drawn = project(chains, 0, 0, 100);
  assert.ok(drawn.every(c => c.points.every(p => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100)));
  const pdb = 'ATOM      2  CA  ALA A   1      11.000  12.000  13.000  1.00 77.00           C\nATOM      5  CB  ALA A   1      11.500  12.500  13.500  1.00 77.00           C';
  assert.deepStrictEqual(parseBackbone(pdb).map(c => [c.id, c.points.length, c.points[0].b]), [['A', 1, 77]]);
  assert.deepStrictEqual(parseBackbone('nothing here'), []);
});
