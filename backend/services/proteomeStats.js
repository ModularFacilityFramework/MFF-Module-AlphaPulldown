// What a proteome's entries say about themselves, counted from UniProt's
// table download (accession, existence level, annotation score, keywords, GO
// terms) while the proteome is downloaded: the ID card shows these counts.
// Every count says how much of it comes from reviewed entries (Swiss-Prot,
// checked by a curator); the rest is UniProt's automatic annotation of
// unreviewed entries (TrEMBL).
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

function bump(map, key, reviewed) {
  const held = map.get(key) || { count: 0, reviewed: 0 };
  held.count += 1;
  if (reviewed) held.reviewed += 1;
  map.set(key, held);
}

function topOf(map, n) {
  return [...map.entries()].sort((a, b) => b[1].count - a[1].count || String(a[0]).localeCompare(String(b[0]))).slice(0, n);
}

function createAccumulator() {
  let columns = null;
  let entries = 0;
  let reviewedEntries = 0;
  // proteins UniProt names "Uncharacterized ..."
  const uncharacterized = { count: 0, reviewed: 0 };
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
    const reviewed = at('Reviewed') === 'reviewed';
    if (reviewed) reviewedEntries += 1;
    // the recommended name comes first; other names follow in brackets
    if (/uncharacteri[sz]ed/i.test(at('Protein names').split(' (')[0])) {
      uncharacterized.count += 1;
      if (reviewed) uncharacterized.reviewed += 1;
    }
    const level = EXISTENCE.find(([re]) => re.test(at('Protein existence')));
    if (level) existence[level[1]] = (existence[level[1]] || 0) + 1;
    const score = Math.floor(Number(at('Annotation')));
    if (score >= 1 && score <= 5) scores[score] = (scores[score] || 0) + 1;
    const words = at('Keywords').split(';').map(w => w.trim()).filter(Boolean);
    const seenGroups = new Set();
    for (const w of new Set(words)) {
      if (!SKIP_KEYWORDS.has(w)) bump(keywords, w, reviewed);
      for (const g of keywordToGroups.get(w) || []) seenGroups.add(g);
    }
    for (const g of seenGroups) bump(groups, g, reviewed);
    for (const [column, aspect] of Object.entries(GO_COLUMNS)) {
      for (const term of new Set(at(column).split(';').map(t => t.trim()).filter(Boolean))) bump(go[aspect], term, reviewed);
    }
  }

  function result() {
    const goOut = {};
    for (const aspect of Object.keys(go)) {
      goOut[aspect] = topOf(go[aspect], TOP_GO).map(([term, held]) => {
        const m = /^(.*?)\s*\[(GO:\d+)\]$/.exec(term);
        return { term: m ? m[1] : term, id: m ? m[2] : '', ...held };
      });
    }
    return {
      entries,
      reviewedEntries,
      uncharacterized: { ...uncharacterized },
      existence,
      annotationScore: scores,
      locationGroups: LOCATION_GROUPS.map(([group]) => ({ group, ...(groups.get(group) || { count: 0, reviewed: 0 }) })),
      topKeywords: topOf(keywords, TOP_KEYWORDS).map(([keyword, held]) => ({ keyword, ...held })),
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
