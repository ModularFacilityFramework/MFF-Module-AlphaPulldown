// The button that takes a proteome into the library. One click starts the
// download; it says what it would do or that it is under way, and why the last
// attempt failed (see utils/releaseState).
import React from 'react';
import styles from '../styles/SequencesTab.module.css';

function DownloadButton({ choice, onClick, forAnyProject }) {
  return forAnyProject(
    <span>
      <button type="button" className={choice.disabled ? styles.btnGray : styles.btnGreen} onClick={onClick} disabled={choice.disabled}>
        {choice.label}
      </button>
      {choice.error && <div className={styles.errorText} role="alert">{`The download failed: ${choice.error}`}</div>}
    </span>
  );
}

export default DownloadButton;
