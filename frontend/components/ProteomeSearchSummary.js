// The line under a proteome search: how many proteomes match, how many are
// loaded and shown, and the button for the next page.
import React from 'react';
import styles from '../styles/SequencesTab.module.css';
import { count } from '../utils/libraryFormat';

export const PAGE_SIZE = 200;

function ProteomeSearchSummary({ found, shown, finding, onMore }) {
  if (!found || !(found.total > 0)) return null;
  return (
    <p className={styles.hint} data-search-count>
      {`${count(found.total)} proteomes match "${found.q}" (${count(found.referenceTotal || 0)} reference); ${count(found.results.length)} loaded, ${count(shown)} shown. Type in the box to narrow the list.`}
      {found.next && (
        <>{' '}<button type="button" className={styles.btnGray} onClick={onMore} disabled={finding}>{finding ? 'Loading...' : `Show ${count(Math.min(PAGE_SIZE, found.total - found.results.length))} more`}</button></>
      )}
    </p>
  );
}

export default ProteomeSearchSummary;
