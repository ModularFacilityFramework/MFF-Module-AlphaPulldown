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
    'components/screen/ScreenRuns.js': /<CollapsibleList[^>]*>[\s\S]*<table className=\{styles\.table\}>[\s\S]*<\/CollapsibleList>/,
    'components/SummaryTab.js': /<CollapsibleList[^>]*>[\s\S]*<table className=\{styles\.table\}>[\s\S]*<\/CollapsibleList>\s*\{open && <Detail/
  };
  for (const [file, pattern] of Object.entries(places)) {
    assert.match(read(file), pattern, `${file} shows its candidate list outside CollapsibleList`);
  }
});
