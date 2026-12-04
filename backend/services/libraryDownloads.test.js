const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const uniprot = require('./uniprotClient');
const { createDownloads, splitReviewed } = require('./libraryDownloads');
const library = require('./libraryService');
const store = require('./libraryStore');
const paths = require('./libraryPaths');

const CARD = uniprot.describeProteomeRecord({
  id: 'UP000000625',
  taxonomy: { scientificName: 'Escherichia coli (strain K12)', taxonId: 83333, mnemonic: 'ECOLI' },
  proteomeType: 'Reference proteome',
  strain: 'K12 / MG1655 / ATCC 47076',
  modified: '2026-07-07',
  proteinCount: 3,
  proteomeStatistics: { reviewedProteinCount: 2, unreviewedProteinCount: 1, isoformProteinCount: 0 },
  genomeAssembly: { assemblyId: 'GCA_000005845.2', level: 'full', source: 'ENA/EMBL', genomeAssemblyUrl: 'https://www.ebi.ac.uk/ena/browser/view/GCA_000005845.2' },
  proteomeCompletenessReport: { buscoReport: { complete: 440, completeSingle: 436, completeDuplicated: 4, fragmented: 0, missing: 0, total: 440, lineageDb: 'enterobacterales_odb10', score: 100 } }
});

const FASTA = '>sp|P00001|AAA_ECOLI Alpha OS=Escherichia coli OX=83333 GN=aaa PE=1 SV=1\nMKV\n'
  + '>sp|P00002|BBB_ECOLI Beta OS=Escherichia coli OX=83333 GN=bbb PE=1 SV=1\nMKVL\n'
  + '>tr|Q00003|CCC_ECOLI Gamma OS=Escherichia coli OX=83333 GN=ccc PE=3 SV=1\nMKVLA\n';
const TSV = 'Entry\tReviewed\tProtein existence\tAnnotation\tKeywords\n'
  + 'P00001\treviewed\tEvidence at protein level\t5.0\tMembrane\nP00002\treviewed\tEvidence at protein level\t4.0\tCytoplasm\nQ00003\tunreviewed\tPredicted\t1.0\t\n';

// A fake UniProt and a fake database; the files are real, in a temporary folder.
function setup(t, { total = 3, reviewedTotal = 2, release = '2026_04', deliveredEntries = 3, table = TSV } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-dl-'));
  const saved = {};
  for (const name of ['proteomeInfo', 'peekRelease', 'downloadProteome', 'streamProteomeTable']) saved[name] = uniprot[name];
  t.after(() => {
    Object.assign(uniprot, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  uniprot.proteomeInfo = async () => CARD;
  uniprot.peekRelease = async ({ reviewedOnly }) => ({ release, releaseDate: '04-November-2026', total: reviewedOnly ? reviewedTotal : total });
  uniprot.downloadProteome = async ({ destPath, onBytes, onEntries }) => {
    fs.writeFileSync(destPath, FASTA);
    onBytes(FASTA.length);
    onEntries(deliveredEntries);
    return { release, releaseDate: '04-November-2026', sha256: crypto.createHash('sha256').update(FASTA).digest('hex'), entries: deliveredEntries, bytes: FASTA.length };
  };
  uniprot.streamProteomeTable = async ({ onLine }) => {
    table.split('\n').forEach(l => onLine(l));
    return { release };
  };
  const rows = [];
  const dbRows = [];
  let lastId = 6;
  const pool = {
    getConnection: async () => ({
      query: async (sql, params) => {
        if (/^INSERT INTO alphapulldown_library_downloads/.test(sql)) return { insertId: ++lastId };
        dbRows.push({ sql, params });
        return [];
      },
      release: () => {}
    })
  };
  const fakeLibrary = { insertProteome: async (conn, metadata) => { rows.push(metadata); } };
  const downloads = createDownloads({ pool, library: fakeLibrary, libraryDir: () => dir });
  return { dir, downloads, rows, dbRows };
}

async function finished(downloads, upid, isoforms = false) {
  const first = await downloads.start({ upid, isoforms, userId: 1 });
  return downloads.wait(first.id);
}

test('a download makes one release folder with both files and a full metadata.json', async t => {
  const { dir, downloads, rows } = setup(t);
  const first = await downloads.start({ upid: 'UP000000625', userId: 1 });
  assert.strictEqual(first.state, 'downloading');
  // the same download is refused while it runs, whoever asks
  await assert.rejects(downloads.start({ upid: 'UP000000625', userId: 2 }), { status: 409, message: 'This download is already running.' });
  const end = await downloads.wait(first.id);
  assert.strictEqual(end.state, 'done');
  const release = path.join(dir, 'proteomes', 'Escherichia_coli_K12_UP000000625', '2026_04');
  assert.deepStrictEqual(fs.readdirSync(release).sort(), ['metadata.json', 'proteome_all.fasta', 'proteome_reviewed.fasta']);
  assert.strictEqual(fs.readFileSync(path.join(release, 'proteome_all.fasta'), 'utf8'), FASTA);
  const reviewed = fs.readFileSync(path.join(release, 'proteome_reviewed.fasta'), 'utf8');
  assert.strictEqual((reviewed.match(/^>/gm) || []).length, 2);
  assert.ok(!reviewed.includes('Q00003'));
  const meta = JSON.parse(fs.readFileSync(path.join(release, 'metadata.json'), 'utf8'));
  assert.strictEqual(meta.upid, 'UP000000625');
  assert.strictEqual(meta.folder, 'Escherichia_coli_K12_UP000000625');
  assert.strictEqual(meta.uniprot.release, '2026_04');
  assert.strictEqual(meta.uniprot.releaseDateIso, '2026-11-04');
  assert.strictEqual(meta.files.all.entries, 3);
  assert.strictEqual(meta.files.all.sha256, crypto.createHash('sha256').update(FASTA).digest('hex'));
  assert.strictEqual(meta.files.reviewed.entries, 2);
  assert.strictEqual(meta.files.reviewed.sha256, crypto.createHash('sha256').update(reviewed).digest('hex'));
  assert.strictEqual(meta.card.busco.score, 100);
  assert.strictEqual(meta.stats.entries, 3);
  assert.deepStrictEqual(meta.stats.existence, { protein: 2, predicted: 1 });
  assert.match(meta.citation, /UP000000625.*2026_04.*04\/11\/2026/);
  assert.match(meta.citation, /\d{2}\/\d{2}\/\d{4}/);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'proteomes')), ['Escherichia_coli_K12_UP000000625']);
  assert.strictEqual(rows.length, 1);
});

test('two requests at once start one download; the other variant is its own', async t => {
  const { downloads } = setup(t);
  const both = await Promise.allSettled([downloads.start({ upid: 'UP000000625', userId: 1 }), downloads.start({ upid: 'UP000000625', userId: 1 })]);
  assert.deepStrictEqual(both.map(r => r.status), ['fulfilled', 'rejected']);
  assert.strictEqual(both[1].reason.status, 409);
  const isoforms = await downloads.start({ upid: 'UP000000625', isoforms: true, userId: 1 });
  assert.strictEqual(isoforms.state, 'downloading');
  await Promise.all([downloads.wait(both[0].value.id), downloads.wait(isoforms.id)]);
});

test('once a download has ended, failed or not, it can be asked for again', async t => {
  const { downloads } = setup(t, { deliveredEntries: 2 });
  assert.strictEqual((await finished(downloads, 'UP000000625')).state, 'error');
  assert.strictEqual((await finished(downloads, 'UP000000625')).state, 'error');
});

test('an entry count that differs from UniProt keeps nothing', async t => {
  const { dir, downloads } = setup(t, { deliveredEntries: 2 });
  const s = await finished(downloads, 'UP000000625');
  assert.strictEqual(s.state, 'error');
  assert.match(s.message, /lists 3 entries but 2 arrived/);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'proteomes')), []);
});

test('a release that is already held is never overwritten or downloaded again', async t => {
  const { dir, downloads, rows } = setup(t);
  const release = path.join(dir, 'proteomes', 'Escherichia_coli_K12_UP000000625', '2026_04');
  fs.mkdirSync(release, { recursive: true });
  fs.writeFileSync(path.join(release, 'proteome_all.fasta'), 'older copy');
  fs.writeFileSync(path.join(release, 'metadata.json'), JSON.stringify({ upid: 'UP000000625', folder: 'Escherichia_coli_K12_UP000000625', files: { all: { name: 'proteome_all.fasta', entries: 1, bytes: 10, sha256: 'x' } }, uniprot: { releaseLabel: '2026_04' } }));
  const s = await finished(downloads, 'UP000000625');
  assert.strictEqual(s.state, 'done');
  assert.strictEqual(s.alreadyHeld, true);
  assert.strictEqual(fs.readFileSync(path.join(release, 'proteome_all.fasta'), 'utf8'), 'older copy');
  assert.strictEqual(rows.length, 1);
});

test('a new UniProt release is a new folder next to the old one', async t => {
  const { dir, downloads } = setup(t, { release: '2026_05' });
  const old = path.join(dir, 'proteomes', 'Escherichia_coli_K12_UP000000625', '2026_04');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'metadata.json'), '{}');
  const s = await finished(downloads, 'UP000000625');
  assert.strictEqual(s.state, 'done');
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'proteomes', 'Escherichia_coli_K12_UP000000625')).sort(), ['2026_04', '2026_05']);
});

test('the isoform variant is its own folder and release label', async t => {
  const { dir, downloads, rows } = setup(t);
  const s = await finished(downloads, 'UP000000625', true);
  assert.strictEqual(s.state, 'done');
  assert.ok(fs.existsSync(path.join(dir, 'proteomes', 'Escherichia_coli_K12_UP000000625', '2026_04_isoforms', 'proteome_all.fasta')));
  assert.strictEqual(rows[0].uniprot.releaseLabel, '2026_04i');
  assert.strictEqual(rows[0].uniprot.isoforms, true);
});

test('a missing library folder is an error, never a guess', async t => {
  const { downloads } = setup(t);
  const bare = createDownloads({ pool: { getConnection: async () => ({ query: async () => ({ insertId: 1 }), release: () => {} }) }, library: {}, libraryDir: () => '' });
  const s = await finished(bare, 'UP000000625');
  assert.strictEqual(s.state, 'error');
  assert.match(s.message, /library folder is not set/);
  assert.ok(downloads);
});

test('the reviewed file keeps only the Swiss-Prot records, and none is written when there are none', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-split-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'all.fasta'), FASTA);
  const out = await splitReviewed(path.join(dir, 'all.fasta'), path.join(dir, 'rev.fasta'));
  assert.strictEqual(out.entries, 2);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'rev.fasta'), 'utf8'), FASTA.split('>tr|')[0]);
  fs.writeFileSync(path.join(dir, 'unrev.fasta'), '>tr|Q1|X_Y x\nMK\n');
  assert.strictEqual(await splitReviewed(path.join(dir, 'unrev.fasta'), path.join(dir, 'none.fasta')), null);
  assert.ok(!fs.existsSync(path.join(dir, 'none.fasta')));
});

test('proteomes in either layout are read and removed', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-both-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const current = { upid: 'UP000000625', release: '2026_04', subset: 'all', folder: 'Escherichia_coli_K12_UP000000625' };
  const older = { upid: 'UP000001584', release: '2025_03', subset: 'reviewed', folder: null };
  fs.mkdirSync(paths.proteomeDir(dir, current), { recursive: true });
  fs.writeFileSync(paths.proteomeFile(dir, current), FASTA);
  fs.writeFileSync(paths.proteomeMetaFile(dir, current), '{}');
  fs.mkdirSync(paths.proteomeDir(dir, older), { recursive: true });
  fs.writeFileSync(paths.proteomeFile(dir, older), FASTA);
  assert.strictEqual((await store.loadIndex(dir, current)).length, 3);
  assert.strictEqual((await store.loadIndex(dir, older)).length, 3);
  assert.ok((await store.diskState(dir, current)).bytes > 0);
  assert.strictEqual(library.versionOf({ upid: 'UP000001584', release_name: '2025_03', subset: 'reviewed', metadata_json: '{"organism":"x"}' }).folder, null);
  assert.strictEqual(library.versionOf({ upid: 'UP000000625', release_name: '2026_04', subset: 'all', metadata_json: '{"folder":"Escherichia_coli_K12_UP000000625"}' }).folder, 'Escherichia_coli_K12_UP000000625');
  await store.removeProteome(dir, current);
  assert.ok(!fs.existsSync(paths.proteomeDir(dir, current)));
  await store.removeProteome(dir, older);
  assert.ok(!fs.existsSync(paths.proteomeDir(dir, older)));
  assert.strictEqual(await store.findProteomeFolder(dir, 'UP000000625'), null);
});
