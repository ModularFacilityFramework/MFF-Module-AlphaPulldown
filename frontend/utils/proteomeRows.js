// The rows of the Library's one proteome table: the proteomes always listed,
// every proteome the library holds and what a UniProt search found, each once.
// Pure functions with no imports (they are unit-tested from the backend's test
// run).

function matches(row, words) {
  const text = [row.suggestedName, row.organism, row.strain, row.upid, row.taxId].filter(Boolean).join(' ').toLowerCase();
  return words.every(word => text.includes(word));
}

const wordsOf = query => String(query || '').toLowerCase().split(/\s+/).filter(Boolean);

// What a search found, narrowed by what is typed in the box now: all of it
// while the box still holds the words searched for, else the proteomes that
// have every typed word in their name, strain, id or taxon.
export function narrowedHits(found, query) {
  const hits = (found && found.results) || [];
  const words = wordsOf(query);
  if (words.length === 0 || (found && found.q === String(query).trim())) return hits;
  return hits.filter(row => matches(row, words));
}

// Reference proteomes first, then the others, the excluded last.
export function kindOf(row) {
  if (row.isReference) return 0;
  return row.excluded || /exclu/i.test(row.proteomeType || '') ? 2 : 1;
}
export const KIND_TEXT = ['Reference', 'Other', 'Excluded'];
// The value the Type column sorts by: the kind, then the name.
export const kindOrder = (row, name) => `${kindOf(row)} ${name} ${row.strain || ''} ${row.upid}`.toLowerCase();

// listed: the rows of the proteomes always listed (null until UniProt has
// answered). held: the library listing, newest release of a proteome first.
// found: { q, results } of the last UniProt search, or null. query: what is in
// the search box; it narrows the table, and a search for those words also
// brings in what UniProt found for them.
export function proteomeRows({ listed, held, found, query }) {
  const rows = new Map();
  (listed || []).forEach(row => rows.set(row.upid, row));
  const hits = (found && found.results) || [];
  const add = row => {
    const there = rows.get(row.upid);
    if (!there) rows.set(row.upid, row);
    // a listed one UniProt did not answer for is filled from what is known
    else if (there.error) rows.set(row.upid, { ...row, suggestedName: there.suggestedName, emblFeatures: there.emblFeatures });
  };
  hits.forEach(add);
  (held || []).forEach(h => { if (h.summary) add(h.summary); });
  const all = [...rows.values()];
  const words = wordsOf(query);
  if (words.length === 0) return all;
  const searched = found && found.q === String(query).trim() ? new Set(hits.map(h => h.upid)) : new Set();
  return all.filter(row => searched.has(row.upid) || matches(row, words));
}

// What the "Reviewed, unreviewed" column sorts by: the reviewed count, then the
// unreviewed one, as one number; null (sorted last) when not recorded.
export function reviewedOrder(row) {
  if (row.reviewedCount === null || row.reviewedCount === undefined) return null;
  return Number(row.reviewedCount) * 1e9 + Number(row.unreviewedCount || 0);
}
