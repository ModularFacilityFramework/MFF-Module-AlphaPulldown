// The plain-words warnings shown on a proteome in the search results and on
// its ID card. They inform and never block a download. Pure functions.
const { coversGenes } = require('./proteinSets');

const BYTES_PER_ENTRY = 460; // measured: E. coli K12 430, M. tuberculosis H37Rv 485 (FASTA)
const FEW_REVIEWED_PERCENT = 10;
const LOW_BUSCO_PERCENT = 90;
const HIGH_BUSCO_DUPLICATION_PERCENT = 5;
const VERY_LARGE_PROTEINS = 20000;

// UniProt does not give a download size, so this is an estimate.
function estimateDownloadBytes(entries) {
  return Math.round((Number(entries) || 0) * BYTES_PER_ENTRY);
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function percent(part, whole) {
  return whole > 0 ? (100 * part) / whole : 0;
}

// card: the record from uniprotClient.describeProteomeRecord. Returns
// [{ code, text }]; an empty list means nothing to say.
function warningsFor(card) {
  const out = [];
  if (!card) return out;
  if (card.excluded) {
    const why = card.exclusionReasons && card.exclusionReasons.length ? ` (${card.exclusionReasons.join('; ')})` : '';
    out.push({ code: 'excluded', text: `UniProt has excluded this proteome${why}. Its sequences may be unreliable: check why before using it.` });
  }
  if (card.redundant) {
    const to = card.redundantTo ? ` It is redundant to ${card.redundantTo}, which holds nearly the same proteins.` : '';
    out.push({ code: 'redundant', text: `UniProt flags this proteome as redundant.${to}` });
  }
  if (!card.isReference && !card.excluded && !card.redundant) {
    out.push({ code: 'non_reference', text: 'This is not a reference proteome: UniProt has not chosen it as the best-annotated proteome of its species, so its annotation may be thinner.' });
  }
  const total = Number(card.proteinCount) || 0;
  if (card.uniparcOnly) {
    out.push({ code: 'uniparc_only', text: 'UniProt keeps no protein entries for this proteome, only bare sequences (UniParc): no gene names, no descriptions, no function or location annotation, and identical proteins appear once.' });
  }
  if (card.reviewedCount !== null && card.reviewedCount !== undefined && total > 0) {
    const pct = percent(card.reviewedCount, card.proteinCount);
    if (card.reviewedCount === 0) {
      out.push({ code: 'no_reviewed', text: 'No reviewed (Swiss-Prot) entries: every annotation (function, location) is automatic, so the Candidates filters on them are less reliable.' });
    } else if (pct < FEW_REVIEWED_PERCENT) {
      const first = `Few reviewed (Swiss-Prot) entries: ${card.reviewedCount.toLocaleString('en-GB')} of ${total.toLocaleString('en-GB')} (${pct.toFixed(1)}%).`;
      const rest = coversGenes(card)
        ? 'They still amount to about one protein per gene, so the reviewed set is the one to use; the annotations of the other entries are automatic.'
        : 'The other annotations (function, location) are automatic, so the Candidates filters on them are less reliable.';
      out.push({ code: 'few_reviewed', text: `${first} ${rest}` });
    }
  }
  if (card.busco) {
    if (card.busco.score !== undefined && card.busco.score !== null && card.busco.score < LOW_BUSCO_PERCENT) {
      out.push({ code: 'low_busco', text: `Low BUSCO completeness (${card.busco.score}%): the genome or its annotation may be incomplete, so some proteins are probably missing.` });
    }
    const dup = percent(card.busco.duplicated, card.busco.total);
    if (card.busco.total > 0 && dup > HIGH_BUSCO_DUPLICATION_PERCENT) {
      out.push({ code: 'high_duplication', text: `Contains gene duplications: a high share of BUSCO marker genes is present in 2 or more copies in this proteome (${card.busco.duplicated} of ${card.busco.total}, ${dup.toFixed(1)}%).` });
    }
  }
  if (total >= VERY_LARGE_PROTEINS) {
    out.push({
      code: 'very_large',
      text: `Very large proteome: ${total.toLocaleString('en-GB')} proteins, a download of about ${formatBytes(estimateDownloadBytes(total))} (estimate). Its features need one database search per protein, so building them all takes a long time on the cluster.`
    });
  }
  return out;
}

module.exports = { BYTES_PER_ENTRY, estimateDownloadBytes, formatBytes, warningsFor };
