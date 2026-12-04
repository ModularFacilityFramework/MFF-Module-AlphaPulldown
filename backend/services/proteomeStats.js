// What a proteome's entries say about themselves, counted from UniProt's
// table download (accession, existence level, annotation score, keywords, GO
// terms) while the proteome is downloaded: the ID card shows these counts.
// Pure functions fed one line at a time, so a large proteome is never held in
// memory and the counting is unit-tested.

const EXISTENCE = [
  [/protein level/i, 'protein'],
  [/transcript level/i, 'transcript'],
  [/homology/i, 'homology'],
  [/predicted/i, 'predicted'],
  [/uncertain/i, 'uncertain']
];

// Where a protein sits, from UniProt's subcellular-location keywords: an
// entry counts once in a group however many of its keywords belong to it.
const LOCATION_GROUPS = [
  ['Membrane', ['Membrane', 'Cell membrane', 'Cell inner membrane', 'Cell outer membrane', 'Transmembrane']],
  ['Cytoplasm', ['Cytoplasm']],
  ['Secreted', ['Secreted']],
  ['Periplasm', ['Periplasm']],
  ['Nucleus', ['Nucleus']],
  ['Mitochondrion', ['Mitochondrion']],
  ['Plastid', ['Plastid', 'Chloroplast']],
  ['Cell wall or surface', ['Cell wall', 'Cell surface']]
];

const TOP_KEYWORDS = 30;
const TOP_GO = 15;
// Not informative as "what the proteins are": every entry carries it.
const SKIP_KEYWORDS = new Set(['Reference proteome', 'Complete proteome']);

const GO_COLUMNS = {
  'Gene Ontology (biological process)': 'process',
  'Gene Ontology (cellular component)': 'component',
  'Gene Ontology (molecular function)': 'function'
};

function bump(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

function topOf(map, n) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);
}

function createAccumulator() {
  let columns = null;
  let entries = 0;
  const existence = {};
  const scores = {};
  const keywords = new Map();
  const groups = new Map();
  const go = { process: new Map(), component: new Map(), function: new Map() };
  const keywordToGroups = new Map();
  for (const [group, words] of LOCATION_GROUPS) for (const w of words) {
    if (!keywordToGroups.has(w)) keywordToGroups.set(w, []);
    keywordToGroups.get(w).push(group);
  }

  function addLine(line) {
    if (!line) return;
    const cells = line.split('\t');
    if (!columns) {
      columns = {};
      cells.forEach((name, i) => { columns[name] = i; });
      return;
    }
    entries += 1;
    const at = name => (columns[name] === undefined ? '' : cells[columns[name]] || '');
    const level = EXISTENCE.find(([re]) => re.test(at('Protein existence')));
    if (level) existence[level[1]] = (existence[level[1]] || 0) + 1;
    const score = Math.floor(Number(at('Annotation')));
    if (score >= 1 && score <= 5) scores[score] = (scores[score] || 0) + 1;
    const words = at('Keywords').split(';').map(w => w.trim()).filter(Boolean);
    const seenGroups = new Set();
    for (const w of new Set(words)) {
      if (!SKIP_KEYWORDS.has(w)) bump(keywords, w);
      for (const g of keywordToGroups.get(w) || []) seenGroups.add(g);
    }
    for (const g of seenGroups) bump(groups, g);
    for (const [column, aspect] of Object.entries(GO_COLUMNS)) {
      for (const term of new Set(at(column).split(';').map(t => t.trim()).filter(Boolean))) bump(go[aspect], term);
    }
  }

  function result() {
    const goOut = {};
    for (const aspect of Object.keys(go)) {
      goOut[aspect] = topOf(go[aspect], TOP_GO).map(([term, count]) => {
        const m = /^(.*?)\s*\[(GO:\d+)\]$/.exec(term);
        return { term: m ? m[1] : term, id: m ? m[2] : '', count };
      });
    }
    return {
      entries,
      existence,
      annotationScore: scores,
      locationGroups: LOCATION_GROUPS.map(([group]) => ({ group, count: groups.get(group) || 0 })),
      topKeywords: topOf(keywords, TOP_KEYWORDS).map(([keyword, count]) => ({ keyword, count })),
      go: goOut
    };
  }

  return { addLine, result };
}

// Counts a whole table given as text (used by tests; the download feeds lines).
function countTable(text) {
  const acc = createAccumulator();
  for (const line of String(text).split(/\r?\n/)) acc.addLine(line);
  return acc.result();
}

module.exports = { createAccumulator, countTable, LOCATION_GROUPS };
