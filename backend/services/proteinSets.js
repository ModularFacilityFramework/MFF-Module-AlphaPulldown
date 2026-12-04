// Reviewed and unreviewed, said the same way everywhere: how many of each a
// set of proteins holds, and which set (all, or reviewed only) suits one
// proteome. "All" is every protein UniProt has for the proteome; "reviewed"
// (Swiss-Prot) is the curator-checked subset; the rest are unreviewed
// (TrEMBL). Pure functions.

// Nearly every protein is reviewed: the two sets are all but the same.
const NEARLY_ALL = 0.95;
// Reviewed entries per gene from which the reviewed set stands for the proteome.
const ONE_PER_GENE = 0.9;

const known = n => typeof n === 'number' && Number.isFinite(n);
const num = n => Number(n).toLocaleString('en-GB');
const share = (part, whole) => (whole > 0 ? `${((100 * part) / whole).toFixed(1)}%` : '');

// "340 reviewed, 3,519 unreviewed", or '' when that was never recorded.
function splitText(reviewed, unreviewed) {
  return known(reviewed) && known(unreviewed) ? `${num(reviewed)} reviewed, ${num(unreviewed)} unreviewed` : '';
}

// Whether the reviewed entries alone amount to about one protein per gene (a
// well curated organism such as human).
function coversGenes(card) {
  return known(card.reviewedCount) && card.geneCount > 0 && card.reviewedCount >= ONE_PER_GENE * card.geneCount;
}

// Which set to pick candidates from, for one UniProt proteome card:
// { use: 'all' | 'reviewed' | 'either' | '', text }.
function adviseSet(card) {
  const total = card.proteinCount || 0;
  const reviewed = card.reviewedCount;
  if (card.uniparcOnly) {
    return { use: 'all', text: 'Use all: UniProt keeps no entries for this proteome, only its sequences (UniParc), so there is no reviewed set and no annotation.' };
  }
  if (!known(reviewed) || total <= 0) return { use: '', text: '' };
  if (reviewed === 0) return { use: 'all', text: `Use all: none of its ${num(total)} proteins is reviewed.` };
  if (reviewed >= NEARLY_ALL * total) {
    return { use: 'either', text: `Either: ${num(reviewed)} of ${num(total)} proteins are reviewed, so the two sets are nearly the same. All misses none.` };
  }
  if (coversGenes(card)) {
    return {
      use: 'reviewed',
      text: `Use reviewed: it already has about one protein per gene (${num(reviewed)} reviewed for ${num(card.geneCount)} genes). `
        + `Most of the ${num(total - reviewed)} unreviewed entries are fragments or alternative versions.`
    };
  }
  return {
    use: 'all',
    text: `Use all: only ${num(reviewed)} of ${num(total)} proteins (${share(reviewed, total)}) are reviewed, so reviewed alone would leave out ${num(total - reviewed)}.`
  };
}

// How many reviewed and unreviewed proteins one release held in the library
// has. `files` are its files ({ subset, entries }), `meta` its metadata.
// Nulls when the release does not say (the older folder layout).
function splitOfRelease(files, meta = {}) {
  const all = files.find(f => f.subset === 'all');
  const rev = files.find(f => f.subset === 'reviewed');
  const expected = meta.uniprot && meta.uniprot.expectedReviewed;
  if (all && rev) return { reviewed: rev.entries, unreviewed: all.entries - rev.entries };
  if (all && known(expected)) return { reviewed: expected, unreviewed: all.entries - expected };
  if (rev) return { reviewed: rev.entries, unreviewed: 0 };
  return { reviewed: null, unreviewed: null };
}

// The same for a list of proteins that each say whether they are reviewed.
function splitOfEntries(entries) {
  const reviewed = entries.filter(e => e.reviewed).length;
  return { reviewed, unreviewed: entries.length - reviewed };
}

module.exports = { splitText, adviseSet, coversGenes, splitOfRelease, splitOfEntries };
