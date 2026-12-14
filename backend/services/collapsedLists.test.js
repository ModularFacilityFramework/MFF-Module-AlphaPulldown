const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const frontend = path.join(__dirname, '../../frontend');
const read = file => fs.readFileSync(path.join(frontend, file), 'utf8');

// User's order (09/12/2026): a long list of candidates is one summary line with
// an open/close toggle, closed at first, its state kept per user. There is no
// browser renderer in this repo, so this checks the wiring in the source.
test('the collapsible list is closed at first and keeps its state for the user', () => {
  const source = read('components/CollapsibleList.js');
  assert.match(source, /usePageState\(`list-open:\$\{stateKey\}`, false,/);
  assert.match(source, /aria-expanded=\{open\}/);
  assert.match(source, /\{open && children\}/);
});

test('every long candidate list sits inside it', () => {
  const places = {
    'components/CandidatesTab.js': /<CollapsibleList[^>]*>\s*<CandidateTable /,
    'components/SummaryTab.js': /<CollapsibleList[^>]*>[\s\S]*<table className=\{styles\.table\}>[\s\S]*<\/CollapsibleList>\s*\{open && <Detail/
  };
  for (const [file, pattern] of Object.entries(places)) {
    assert.match(read(file), pattern, `${file} shows its candidate list outside CollapsibleList`);
  }
});

// User's order (14/12/2026): the results of a screen are open at once, with no
// expand click, sorted best first and plotted. This replaces the 09/12 rule for
// that one page.
test('the results of a screen are open at once, best first, with the graph', () => {
  const source = read('components/screen/ScreenRuns.js');
  assert.doesNotMatch(source, /CollapsibleList/);
  assert.match(source, /defaultSort: BEST_FIRST/);
  assert.match(source, /<ResultsPlot /);
});

test('screens and MSA runs already made are shown to everybody who reads the project, whatever else is missing', () => {
  const tab = fs.readFileSync(path.join(__dirname, '../../frontend/components/ScreenTab.js'), 'utf8');
  // with no saved list, an unconfirmed bait or no write access the results and the runs still show
  const noLists = tab.slice(tab.indexOf('if (lists.length === 0)'), tab.indexOf('return (', tab.indexOf('if (lists.length === 0)') + 200));
  assert.match(noLists, /<ScreenRuns /);
  assert.match(noLists, /<MsaTab [^>]*canEdit=\{false\}/);
  assert.match(tab, /canEdit === false && project && <MsaTab /);
  const unconfirmed = tab.slice(tab.indexOf("target.status !== 'confirmed'"), tab.indexOf('if (lists === null)'));
  assert.match(unconfirmed, /<ScreenRuns /);
  // the saved lists failing to load (or still loading) does not take the screens away
  const unread = tab.slice(tab.indexOf('if (lists === null)'), tab.indexOf('if (lists.length === 0)'));
  assert.match(unread, /<ScreenRuns /);
  assert.match(unread, /<MsaTab [^>]*canEdit=\{false\}/);
});
