// A long list of candidates folded to one summary line ("8 candidates") with an
// open/close toggle. Closed at first; open or closed is kept for the user.
import React from 'react';
import styles from '../styles/SequencesTab.module.css';
import { usePageState } from '../utils/pageState';

// "8 candidates", "1 candidate", "No candidates".
export function candidatesText(n, extra = '') {
  const base = n === 0 ? 'No candidates' : `${n.toLocaleString('en-GB')} candidate${n === 1 ? '' : 's'}`;
  return extra ? `${base}${extra}` : base;
}

function CollapsibleList({ stateKey, summary, children }) {
  const [open, setOpen] = usePageState(`list-open:${stateKey}`, false, v => typeof v === 'boolean');
  return (
    <div data-collapsible-list>
      <p>
        <button type="button" className={styles.btnGray} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? '▾ ' : '▸ '}{summary}
        </button>
        <span className={styles.muted}>{open ? ' Close the list' : ' Open the list'}</span>
      </p>
      {open && children}
    </div>
  );
}

export default CollapsibleList;
