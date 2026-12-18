// The proteome downloads: running ones with a progress bar, and the last few
// that finished, failed or were cut off (a restart starts them again from
// the beginning: UniProt's stream cannot be resumed).
import React from 'react';
import { formatDateTime } from '../utils/dates';
import { formatBytes, count, splitText, releaseText } from '../utils/libraryFormat';
import styles from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';
import { HelpIcon } from '../utils/help';

const SHOWN_FINISHED = 4;

function progressOf(d) {
  if (d.expectedEntries > 0) return { value: d.entries, max: d.expectedEntries };
  if (d.estimatedBytes > 0) return { value: Math.min(d.bytes, d.estimatedBytes), max: d.estimatedBytes };
  return { value: 0, max: 1 };
}

function stateText(d) {
  if (d.state === 'done') return d.alreadyHeld ? 'already in the library, nothing downloaded' : 'done';
  if (d.state === 'interrupted') return 'interrupted';
  if (d.state === 'error') return 'failed';
  return d.phase || 'downloading';
}

// Reviewed and unreviewed numbers of a download: UniProt's while it runs,
// then those of the release in the library.
function setOf(d, held) {
  if (d.state === 'downloading') {
    return d.expectedReviewed === undefined ? '' : splitText(d.expectedReviewed, d.expectedEntries - d.expectedReviewed);
  }
  const there = d.state === 'done' && held.find(h => h.upid === d.upid && h.release === d.release);
  return there ? splitText(there.reviewedCount, there.unreviewedCount) : '';
}

// `startFor(d)`: { busy, error } of that proteome and variant now.
// canDownload: only staff may start a download again.
function DownloadsPanel({ downloads, held, startFor, onRestart, canDownload }) {
  const running = downloads.filter(d => d.state === 'downloading');
  const finished = downloads.filter(d => d.state !== 'downloading').slice(0, SHOWN_FINISHED);
  if (downloads.length === 0) return null;
  return (
    <div>
      <h4 className={styles.sectionTitle}>Downloads <HelpIcon page="library" anchor="download" label="Help on downloading" /></h4>
      {[...running, ...finished].map(d => {
        const { value, max } = progressOf(d);
        const again = startFor(d);
        const label = `${d.upid}${d.organism ? ` ${d.organism}` : ''}${d.release ? `, release ${releaseText(d.release)}` : ''}`;
        return (
          <div key={d.id} className={own.downloadRow}>
            <div className={own.downloadHead}>
              <strong>{label}</strong>
              <span className={`mff-chip ${d.state === 'done' ? 'mff-chip-ok' : d.state === 'downloading' ? 'mff-chip-info' : 'mff-chip-warn'}`}>{stateText(d)}</span>
              {d.isoforms && <span className="mff-muted">with isoforms</span>}
              {setOf(d, held) && <span>{setOf(d, held)}</span>}
              {canDownload && (d.state === 'error' || d.state === 'interrupted') && (
                <button type="button" className={again.busy ? 'mff-btn mff-btn-small' : 'mff-btn mff-btn-primary mff-btn-small'} onClick={() => onRestart(d)} disabled={again.busy}>
                  {again.busy ? 'Downloading…' : 'Start again'}
                </button>
              )}
            </div>
            {d.state === 'downloading' && (
              <>
                <progress className={own.progress} value={value} max={max} aria-label={`Download of ${d.upid}`} />
                <div className="mff-hint">
                  {d.expectedEntries > 0 ? `${count(d.entries)} of ${count(d.expectedEntries)} entries, ` : ''}
                  {`${formatBytes(d.bytes)}${d.estimatedBytes ? ` of about ${formatBytes(d.estimatedBytes)} (estimate)` : ''}. `}
                  It goes on if you leave this page.
                </div>
              </>
            )}
            {d.message && <div className={d.state === 'done' ? 'mff-hint' : 'mff-danger-text'}>{d.message}</div>}
            {again.error && <div className="mff-danger-text">{again.error}</div>}
            {d.state !== 'downloading' && d.finishedAt && <div className="mff-muted">{formatDateTime(d.finishedAt)}</div>}
          </div>
        );
      })}
    </div>
  );
}

export default DownloadsPanel;
