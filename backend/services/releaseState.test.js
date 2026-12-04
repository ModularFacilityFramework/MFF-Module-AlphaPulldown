const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// The screen's helper is an ES module with no imports: load its source as it
// is, without the export keywords.
function releaseState() {
  const source = fs.readFileSync(path.join(__dirname, '../../frontend/utils/releaseState.js'), 'utf8').replace(/^export /gm, '');
  // eslint-disable-next-line no-new-func
  return new Function(`${source}\nreturn { downloadChoice, heldReleases, latestDownload, isDownloading, buttonState, libraryStatus, sizeOnDisk };`)();
}

const { downloadChoice, heldReleases, latestDownload, isDownloading, buttonState, libraryStatus, sizeOnDisk } = releaseState();

test('nothing held: Download', () => {
  assert.deepStrictEqual(downloadChoice([], '2026_04', false), { label: 'Download', disabled: false });
});

test('the current release held: up to date, and no download', () => {
  assert.deepStrictEqual(downloadChoice(['2026_03', '2026_04'], '2026_04', false), { label: 'Up to date (2026_04)', disabled: true });
});

test('a newer release at UniProt is offered, naming the one held', () => {
  assert.deepStrictEqual(downloadChoice(['2026_04', '2026_02'], '2026_05', false), { label: 'Download new release 2026_05 (have 2026_04)', disabled: false });
});

test('isoforms are their own copy', () => {
  assert.deepStrictEqual(downloadChoice(['2026_04'], '2026_04', true), { label: 'Download with isoforms (2026_04)', disabled: false });
  assert.deepStrictEqual(downloadChoice(['2026_04i'], '2026_04', false), { label: 'Download without isoforms (2026_04)', disabled: false });
  assert.deepStrictEqual(downloadChoice(['2026_04i'], '2026_04', true), { label: 'Up to date (2026_04, with isoforms)', disabled: true });
});

test('when UniProt cannot be asked, nothing is claimed', () => {
  assert.deepStrictEqual(downloadChoice(['2026_04'], '', false), { label: 'Download current release (have 2026_04)', disabled: false });
});

test('a release held only as reviewed entries does not count as held', () => {
  const library = [
    { upid: 'UP000000625', release: '2026_04', files: [{ subset: 'reviewed' }] },
    { upid: 'UP000000625', release: '2026_03', files: [{ subset: 'all' }, { subset: 'reviewed' }] },
    { upid: 'UP000000001', release: '2026_04', files: [{ subset: 'all' }] }
  ];
  assert.deepStrictEqual(heldReleases(library, 'UP000000625'), ['2026_03']);
});

const dl = (id, state, extra = {}) => ({ id, upid: 'UP000000625', isoforms: false, state, message: '', ...extra });

test('the running download speaks for a proteome and variant, otherwise the newest', () => {
  assert.strictEqual(latestDownload([dl(3, 'done'), dl(2, 'downloading')], 'UP000000625', false).id, 2);
  assert.strictEqual(latestDownload([dl(2, 'error'), dl(3, 'done')], 'UP000000625', false).id, 3);
  assert.strictEqual(latestDownload([dl(3, 'downloading', { isoforms: true })], 'UP000000625', false), null);
  assert.strictEqual(latestDownload([dl(3, 'done')], 'UP000000001', false), null);
});

test('Downloading… from the click until the download ends', () => {
  const busy = { label: 'Downloading…', disabled: true, error: '' };
  const state = (download, start) => buttonState({ releases: [], current: '2026_04', isoforms: false, download, start });
  assert.deepStrictEqual(state(null, { id: null, error: '' }), busy); // clicked, not answered
  assert.deepStrictEqual(state(dl(4, 'error'), { id: 5, error: '' }), busy); // answered, not listed yet
  assert.deepStrictEqual(state(dl(5, 'downloading'), null), busy); // after leaving and coming back
  assert.strictEqual(isDownloading(dl(5, 'done'), { id: 5, error: '' }), false);
});

test('after success: up to date; after a failure: Download again, with the error', () => {
  assert.deepStrictEqual(buttonState({ releases: ['2026_04'], current: '2026_04', isoforms: false, download: dl(5, 'done') }),
    { label: 'Up to date (2026_04)', disabled: true, error: '' });
  assert.deepStrictEqual(buttonState({ releases: [], current: '2026_04', isoforms: false, download: dl(5, 'error', { message: 'UniProt answered 500' }) }),
    { label: 'Download', disabled: false, error: 'UniProt answered 500' });
  assert.deepStrictEqual(buttonState({ releases: [], current: '2026_04', isoforms: false, download: null, start: { id: null, error: 'You need a project first' } }),
    { label: 'Download', disabled: false, error: 'You need a project first' });
});

test('the status column says what the library has of a proteome', () => {
  const proteomes = [
    { upid: 'UP000000625', release: '2026_03', files: [{ subset: 'all' }] },
    { upid: 'UP000000625', release: '2026_04', files: [{ subset: 'all' }] },
    { upid: 'UP000000757', release: '2025_01', files: [{ subset: 'reviewed' }] }
  ];
  const of = more => libraryStatus({ proteomes, upid: 'UP000000625', current: '2026_04', isoforms: false, downloading: false, ...more }).text;
  assert.strictEqual(of({ upid: 'UP000005640' }), 'Not downloaded');
  assert.strictEqual(of({ downloading: true }), 'Downloading…');
  assert.strictEqual(of({}), 'Up to date (2026_04)');
  assert.strictEqual(of({ current: '2026_05' }), 'New release available (have 2026_04)');
  assert.strictEqual(of({ current: '' }), 'Downloaded (2026_04)');
  assert.strictEqual(of({ isoforms: true }), 'Downloaded without isoforms (2026_04)');
  assert.strictEqual(of({ upid: 'UP000000757' }), 'Reviewed entries only (2025_01)');
});

test('the size on disk is that of the release the status speaks of', () => {
  const held = (release, bytesOnDisk, subset = 'all') => ({ upid: 'UP000000625', release, bytesOnDisk, files: [{ subset }] });
  assert.strictEqual(sizeOnDisk([], 'UP000000625', false), null);
  assert.strictEqual(sizeOnDisk([held('2026_04', 200), held('2026_02', 100), held('2026_05i', 900)], 'UP000000625', false), 200);
  assert.strictEqual(sizeOnDisk([held('2026_04', 200), held('2026_04i', 900)], 'UP000000625', true), 900);
  assert.strictEqual(sizeOnDisk([held('2026_04', 50, 'reviewed')], 'UP000000625', false), 50);
  assert.strictEqual(sizeOnDisk([held('2026_04', 0)], 'UP000000625', false), null);
});

