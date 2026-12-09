// The proteins a screen needs features for: the chains of the bait and the
// candidates of one saved list, as the rows the feature run reads
// (alphapulldown_project_sequences, source 'screen'). Pure functions.
//
// A protein of the genome's proteome is named by its UniProt accession, the
// name the shared feature set files use, so a protein the precompute already
// did is found and never done twice. A bait chain that is not exactly a
// protein of that proteome (an edited or mutated sequence, an own sequence) is
// not: it is named by its chain label and built for this project alone.
const { sanitizeName } = require('./fastaTools');
const { outsideRows } = require('./outsideCandidates');

const SOURCE = 'screen';

// chains: the bait's chains ({ label, accession, sequence, copies }).
// entries: the proteome's proteins ({ accession, sequence, description }).
// candidates: the saved list's rows ({ accession }).
// outside: the proteins the list holds from outside the genome (added by hand).
// Returns { rows, notFound } where rows are { role, name, description, sequence,
// length, copies, accession, inProteome }.
function screenRows({ chains, entries, candidates, outside = [] }) {
  const byAccession = new Map(entries.map(e => [e.accession, e]));
  const rows = [];
  const taken = new Set();
  const used = (role, name) => taken.has(`${role}:${name}`);

  for (const chain of chains) {
    const entry = chain.accession ? byAccession.get(chain.accession) : null;
    const exact = !!entry && entry.sequence === chain.sequence;
    let name = exact ? chain.accession : sanitizeName(chain.label) || 'bait';
    for (let n = 2; used('bait', name); n += 1) name = `${sanitizeName(chain.label) || 'bait'}_${n}`;
    taken.add(`bait:${name}`);
    rows.push({
      role: 'bait', name, description: chain.label, sequence: chain.sequence, length: chain.sequence.length,
      copies: chain.copies || 1, accession: exact ? chain.accession : null, inProteome: exact
    });
  }

  const notFound = [];
  for (const candidate of candidates) {
    const entry = byAccession.get(candidate.accession);
    if (!entry) {
      notFound.push(candidate.accession);
      continue;
    }
    if (used('candidate', entry.accession)) continue;
    taken.add(`candidate:${entry.accession}`);
    rows.push({
      role: 'candidate', name: entry.accession, description: entry.description || '', sequence: entry.sequence, length: entry.sequence.length,
      copies: 1, accession: entry.accession, inProteome: true
    });
  }
  rows.push(...outsideRows(outside, new Set(rows.filter(r => r.role === 'candidate').map(r => r.name))));
  return { rows, notFound };
}

module.exports = { SOURCE, screenRows };
