// The button that takes a proteome into the library. One click starts the
// download; it says what it would do or that it is under way, and why the last
// attempt failed (see utils/releaseState). Only staff may start a download:
// for anyone else a button that would start one is replaced by forStaff's
// short reason; one that only reports (up to date, downloading) stays.
import React from 'react';

function DownloadButton({ choice, onClick, forStaff }) {
  const shown = (
    <span>
      <button type="button" className={choice.disabled ? 'mff-btn mff-btn-small' : 'mff-btn mff-btn-primary mff-btn-small'} onClick={onClick} disabled={choice.disabled}>
        {choice.label}
      </button>
      {choice.error && <div className="mff-danger-text" role="alert">{`The download failed: ${choice.error}`}</div>}
    </span>
  );
  return choice.disabled ? shown : forStaff(shown);
}

export default DownloadButton;
