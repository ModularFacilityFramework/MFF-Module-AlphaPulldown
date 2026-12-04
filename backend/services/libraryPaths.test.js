const test = require('node:test');
const assert = require('node:assert');
const paths = require('./libraryPaths');

const CONFIG = { format: 'af3_json', maxTemplateDate: '2050-01-01', dataDir: '/data/db' };

test('a library directory is an absolute plain path without dot segments', () => {
  assert.ok(paths.isValidLibraryDir('/path/to/alphapulldown_library'));
  ['', 'relative/path', '/a/../b', '/a/./b', '/a b', '/a;rm', '/', null, undefined, 5].forEach(bad => assert.ok(!paths.isValidLibraryDir(bad), String(bad)));
});

test('a proteome version has one folder per UniProt id, release and subset', () => {
  assert.strictEqual(
    paths.proteomeDir('/lib', { upid: 'UP000001584', release: '2025_03', subset: 'all' }),
    '/lib/proteomes/UP000001584/2025_03/all'
  );
  assert.throws(() => paths.proteomeDir('/lib', { upid: 'UP1', release: '2025_03', subset: 'all' }));
  assert.throws(() => paths.proteomeDir('/lib', { upid: 'UP000001584', release: '../x', subset: 'all' }));
  assert.throws(() => paths.proteomeDir('/lib', { upid: 'UP000001584', release: '2025_03', subset: 'other' }));
});

test('the feature set key names the proteome version, the tag and the configuration', () => {
  const key = paths.featureSetKey({ upid: 'UP000001584', release: '2025_03', subset: 'reviewed', tag: '2026a', ...CONFIG });
  assert.match(key, /^UP000001584_2025_03_reviewed_2026a_[0-9a-f]{8}$/);
  assert.strictEqual(paths.featureSetDir('/lib', key), `/lib/features/${key}`);
});

test('a different template date, database folder or format is a different feature set', () => {
  const base = paths.configHash(CONFIG);
  assert.strictEqual(paths.configHash({ ...CONFIG }), base);
  assert.notStrictEqual(paths.configHash({ ...CONFIG, maxTemplateDate: '2023-01-01' }), base);
  assert.notStrictEqual(paths.configHash({ ...CONFIG, dataDir: '/other' }), base);
  assert.notStrictEqual(paths.configHash({ ...CONFIG, format: 'pkl' }), base);
});

test('keys and tags that could escape the library are refused', () => {
  assert.throws(() => paths.featureSetKey({ upid: 'UP000001584', release: '2025_03', subset: 'all', tag: '../x', ...CONFIG }));
  assert.throws(() => paths.featureSetDir('/lib', '../../etc'));
  assert.throws(() => paths.featureSetDir('/lib', 'UP000001584_2025_03_all_tag'));
});

test('isInside accepts the folder itself and what is below it, never a sibling', () => {
  assert.ok(paths.isInside('/lib', '/lib'));
  assert.ok(paths.isInside('/lib', '/lib/features/x'));
  assert.ok(!paths.isInside('/lib', '/library2'));
  assert.ok(!paths.isInside('/lib', '/lib/../etc'));
});

test('a proteome folder is Genus_species_strain_UPID in plain ASCII', () => {
  const name = (organism, strain, upid) => paths.proteomeFolderName({ organism, strain, upid });
  assert.strictEqual(name('Escherichia coli (strain K12)', 'K12 / MG1655 / ATCC 47076', 'UP000000625'), 'Escherichia_coli_K12_UP000000625');
  // the culture-collection number is not the name people use
  assert.strictEqual(name('Mycobacterium tuberculosis (strain ATCC 25618 / H37Rv)', 'ATCC 25618 / H37Rv', 'UP000001584'), 'Mycobacterium_tuberculosis_H37Rv_UP000001584');
  // a strain only in UniProt's strain field
  assert.strictEqual(name('Bacteroides cellulosilyticus', 'WH2', 'UP000061809'), 'Bacteroides_cellulosilyticus_WH2_UP000061809');
  // symbols and spaces inside the strain become one underscore
  assert.strictEqual(name('Trypanosoma brucei brucei (strain 927/4 GUTat10.1)', '927/4 GUTat10.1', 'UP000008524'), 'Trypanosoma_brucei_927_4_GUTat10_1_UP000008524');
  assert.strictEqual(name('Homo sapiens', '', 'UP000005640'), 'Homo_sapiens_UP000005640');
  assert.strictEqual(name('Pseudomonas aeruginosa (strain Ü-1)', '', 'UP000002438'), 'Pseudomonas_aeruginosa_U_1_UP000002438');
  assert.strictEqual(name('', '', 'UP000005640'), 'Unknown_species_UP000005640');
  assert.ok(paths.FOLDER_NAME.test(name('Escherichia coli (strain K12)', '', 'UP000000625')));
  assert.throws(() => name('x', '', 'not-an-id'));
});

test('a release is a folder of FASTA files and one metadata.json, isoforms in their own folder', () => {
  const v = { upid: 'UP000000625', release: '2026_04', subset: 'all', folder: 'Escherichia_coli_K12_UP000000625' };
  assert.strictEqual(paths.proteomeDir('/lib', v), '/lib/proteomes/Escherichia_coli_K12_UP000000625/2026_04');
  assert.strictEqual(paths.proteomeFile('/lib', v), '/lib/proteomes/Escherichia_coli_K12_UP000000625/2026_04/proteome_all.fasta');
  assert.strictEqual(paths.proteomeFile('/lib', { ...v, subset: 'reviewed' }), '/lib/proteomes/Escherichia_coli_K12_UP000000625/2026_04/proteome_reviewed.fasta');
  assert.strictEqual(paths.proteomeMetaFile('/lib', v), '/lib/proteomes/Escherichia_coli_K12_UP000000625/2026_04/metadata.json');
  assert.strictEqual(paths.proteomeDir('/lib', { ...v, release: '2026_04i' }), '/lib/proteomes/Escherichia_coli_K12_UP000000625/2026_04_isoforms');
  assert.throws(() => paths.proteomeDir('/lib', { ...v, folder: '../etc' }));
});

test('the older layout is still addressed as it was written', () => {
  const v = { upid: 'UP000000625', release: '2025_03', subset: 'reviewed' };
  assert.strictEqual(paths.proteomeFile('/lib', v), '/lib/proteomes/UP000000625/2025_03/reviewed/proteome.fasta');
  assert.strictEqual(paths.proteomeMetaFile('/lib', v), '/lib/proteomes/UP000000625/2025_03/reviewed/metadata.json');
});

test('a feature set of the isoform variant has its own key', () => {
  const key = paths.featureSetKey({ upid: 'UP000000625', release: '2026_04i', subset: 'all', tag: 'v1', ...CONFIG });
  assert.match(key, /^UP000000625_2026_04i_all_v1_[0-9a-f]{8}$/);
  assert.strictEqual(paths.featureSetKeyOfPath('/lib', `/lib/features/${key}/x_af3_input.json.xz`), key);
});
