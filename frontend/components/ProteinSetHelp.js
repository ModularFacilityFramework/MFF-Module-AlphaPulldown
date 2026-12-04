// What a person is choosing when they take a proteome, in plain words: all or
// reviewed entries, what "unreviewed" means, which set suits this proteome,
// isoforms and reference proteomes. Shown over the suggestions and search
// results, and on the ID card with that proteome's own numbers. Open or
// closed is remembered per user.
import React from 'react';
import { usePageState } from '../utils/pageState';
import { count, percentText } from '../utils/libraryFormat';
import styles from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';

const GENERAL_ADVICE = 'In bacteria and parasites most proteins are unreviewed, so use "all". For well curated organisms such as human, '
  + 'the reviewed set already has about one protein per gene and most of the rest are fragments or alternative versions, so "reviewed" is usually right.';

function numbers(p) {
  if (!p || p.reviewedCount === null || p.reviewedCount === undefined || !p.proteinCount) return '';
  return `For this proteome: all = ${count(p.proteinCount)} proteins: ${count(p.reviewedCount)} reviewed (${percentText(p.reviewedCount, p.proteinCount)}), `
    + `${count(p.unreviewedCount)} unreviewed (${percentText(p.unreviewedCount, p.proteinCount)}).`;
}

function ProteinSetHelp({ proteome, advice }) {
  const [open, setOpen] = usePageState('library:set-help-open', true, v => typeof v === 'boolean');
  const mine = numbers(proteome);
  return (
    <div className={own.helpBox}>
      <button type="button" className={own.helpToggle} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '▾ ' : '▸ '}What am I choosing? All or reviewed proteins
      </button>
      {mine && <div>{mine}</div>}
      {advice && advice.text && <div><strong>{advice.text}</strong></div>}
      {open && (
        <ul className={own.helpList}>
          <li><strong>All</strong> is every protein UniProt has for the proteome: reviewed (Swiss-Prot) and unreviewed (TrEMBL). <strong>Reviewed</strong> is only the subset a curator has checked.</li>
          <li>
            <strong>Unreviewed</strong> does not mean doubtful sequence: it is real, translated automatically from the genome. But the name, function, location and GO terms are predicted by
            UniProt&apos;s automatic systems (rules, InterPro families and domains, predicted transmembrane helices and signal peptides), not checked by a curator. Such proteins can still be
            classified, with less confidence; many are named &quot;Uncharacterized protein&quot;. Unreviewed entries can include fragments and duplicates.
          </li>
          {!(advice && advice.text) && <li><strong>Which to choose:</strong> {GENERAL_ADVICE}</li>}
          <li><strong>Canonical or isoforms:</strong> canonical is one sequence per gene; isoforms add the other versions of the same genes, so more, nearly identical proteins to screen.</li>
          <li><strong>Reference or not:</strong> a reference proteome is the one UniProt chose to represent its species, usually the best annotated; others may be thinner, some with sequences only.</li>
        </ul>
      )}
      {!open && <p className={styles.hint}>Open for what reviewed, unreviewed, isoforms and reference mean.</p>}
    </div>
  );
}

export default ProteinSetHelp;
