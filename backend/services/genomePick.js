// Which proteome is the genome of a UniProt entry: the entry lists the
// proteomes it belongs to, and when there are several the reference proteome
// is preferred, then the one matching the entry's strain or taxon. Pure
// functions (no network), so the preference is unit-tested.

const MOST_CONSIDERED = 25;

// The proteome ids an entry cross-references, once each.
function proteomeIds(entry) {
  return [...new Set((entry.proteomes || []).map(p => p.upid).filter(upid => /^UP\d{9}$/.test(upid)))];
}

// Whether the proteome's strain is the one in the entry's organism name, e.g.
// "K12" in "Escherichia coli (strain K12)". UniProt separates synonyms by " / ".
function sameStrain(entry, card) {
  const organism = String(entry.organism || '').toLowerCase();
  return String(card.strain || '')
    .toLowerCase()
    .split(/\s+\/\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 1)
    .some(s => organism.includes(s));
}

// Most preferred first.
function rankOf(entry, card) {
  return [
    card.excluded ? 1 : 0,
    card.redundant ? 1 : 0,
    card.isReference ? 0 : 1,
    sameStrain(entry, card) ? 0 : 1,
    Number(card.taxId) === Number(entry.taxId) ? 0 : 1,
    -(card.proteinCount || 0)
  ];
}

function compare(a, b) {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

// entry: from uniprotClient.fetchEntry. cards: the proteome records of its
// cross-references. Returns { card, reason } (card null when there are none).
function pickProteome(entry, cards) {
  if (cards.length === 0) return { card: null, reason: '' };
  const [card] = cards.slice().sort((a, b) => compare(rankOf(entry, a), rankOf(entry, b)) || a.upid.localeCompare(b.upid));
  const why = [];
  if (card.isReference) why.push('it is a reference proteome');
  if (sameStrain(entry, card)) why.push('it matches the entry\'s strain');
  else if (Number(card.taxId) === Number(entry.taxId)) why.push('it matches the entry\'s taxon');
  const among = cards.length === 1
    ? `the proteome UniProt lists for ${entry.accession}`
    : `chosen among the ${cards.length} proteomes UniProt lists for ${entry.accession}${why.length ? ` because ${why.join(' and ')}` : ''}`;
  return { card, reason: among };
}

function noProteomeReason(entry) {
  return `UniProt lists no proteome for ${entry.accession}${entry.organism ? ` (${entry.organism})` : ''}, so the genome cannot be taken from it. Choose it by hand below.`;
}

module.exports = { MOST_CONSIDERED, proteomeIds, sameStrain, pickProteome, noProteomeReason };
