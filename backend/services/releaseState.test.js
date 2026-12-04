const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// The screen's helper is an ES module with no imports: load its source as it
// is, without the export keywords.
function releaseState() {
  const source = fs.readFileSync(path.join(__dirname, '../../frontend/utils/releaseState.js'), 'utf8').replace(/^export /gm, '');
  // eslint-disable-next-line no-new-func
  return new Function(`${source}\nreturn { downloadChoice, heldReleases, VERY_LARGE_PROTEINS };`)();
}

const { downloadChoice, heldReleases, VERY_LARGE_PROTEINS } = releaseState();

test('the screen asks first from the size the backend calls very large', () => {
  const { warningsFor } = require('./proteomeWarnings');
  const codes = n => warningsFor({ proteinCount: n, reviewedCount: n, isReference: true }).map(w => w.code);
  assert.ok(codes(VERY_LARGE_PROTEINS).includes('very_large'));
  assert.ok(!codes(VERY_LARGE_PROTEINS - 1).includes('very_large'));
});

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
