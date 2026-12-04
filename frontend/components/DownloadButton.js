// The button that takes a proteome into the library. It says what it would do
// (see utils/releaseState), and for a very large proteome asks first, showing
// its size.
import React, { useState } from 'react';
import { count, formatBytes } from '../utils/libraryFormat';
import { VERY_LARGE_PROTEINS } from '../utils/releaseState';
import styles from '../styles/SequencesTab.module.css';

function DownloadButton({ choice, proteins, bytes, onClick, forAnyProject }) {
  const [asking, setAsking] = useState(false);
  const large = (proteins || 0) >= VERY_LARGE_PROTEINS;
  if (asking && !choice.disabled) {
    return forAnyProject(
      <span>
        <span className={styles.hint}>{`Very large: ${count(proteins)} proteins, about ${formatBytes(bytes)} (an estimate). `}</span>
        <button type="button" className={styles.btnGreen} onClick={() => { setAsking(false); onClick(); }}>Yes, download</button>
        {' '}
        <button type="button" className={styles.btnGray} onClick={() => setAsking(false)}>Cancel</button>
      </span>
    );
  }
  return forAnyProject(
    <button
      type="button"
      className={choice.disabled ? styles.btnGray : styles.btnGreen}
      onClick={() => (large ? setAsking(true) : onClick())}
      disabled={choice.disabled}
    >
      {choice.label}
    </button>
  );
}

export default DownloadButton;
