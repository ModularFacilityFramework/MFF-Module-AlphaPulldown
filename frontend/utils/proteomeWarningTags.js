// The warnings of a proteome as small marks in its row: a short label, the
// proteome's own sentence as the tooltip, and each mark explained once above
// the table. (Not being a reference proteome is the Type column's job.)
export const WARNING_TAGS = {
  excluded: { label: 'Excluded', note: 'UniProt has excluded the proteome; its sequences may be unreliable.' },
  redundant: { label: 'Redundant', note: 'UniProt flags the proteome as nearly the same as another one.' },
  uniparc_only: { label: 'Bare sequences', note: 'UniProt keeps no protein entries for it, only sequences: no names or annotation.' },
  no_reviewed: { label: 'No reviewed', note: 'No reviewed (Swiss-Prot) entries: every annotation (function, location) is automatic, so the Candidates filters on them are less reliable.' },
  few_reviewed: { label: 'Few reviewed', note: 'Few reviewed (Swiss-Prot) entries: most annotations are automatic.' },
  low_busco: { label: 'Low BUSCO', note: 'Low BUSCO completeness: the genome or its annotation may be incomplete.' },
  high_duplication: { label: 'Contains gene duplications', note: 'Contains gene duplications: a high share of BUSCO marker genes is present in 2 or more copies in this proteome.' },
  very_large: { label: 'Very large', note: 'A very large proteome: building all its features takes a long time on the cluster.' }
};

// The marks of one row: [{ code, label, text }], the proteome's own sentence as text.
export function tagsOf(row) {
  return (row.warnings || []).filter(w => WARNING_TAGS[w.code]).map(w => ({ code: w.code, label: WARNING_TAGS[w.code].label, text: w.text }));
}

// The explanations to show once: one per mark that some row has, in a fixed order.
export function legendFor(rows) {
  const present = new Set();
  rows.forEach(row => tagsOf(row).forEach(t => present.add(t.code)));
  return Object.keys(WARNING_TAGS).filter(code => present.has(code)).map(code => ({ code, ...WARNING_TAGS[code] }));
}
