// The proteome table of the Library tab: one row each for what is always
// listed, what the library holds and what a search found. Clicking a row opens
// its ID card. Warnings stay under the row; they never stop a download.
import React from 'react';
import { useSortedRows, SortHeader } from '../utils/sortableTable';
import { formatBytes, percentText, splitText } from '../utils/libraryFormat';
import DownloadButton from './DownloadButton';
import { reviewedOrder } from '../utils/proteomeRows';
import styles from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';
import { HelpTip } from '../utils/help';
import { isGoing, progressText } from '../utils/featureRuns';

const EMBL_NOTE = 'EMBL has precomputed features for it. They are AlphaFold 2 features: they do not replace the AlphaFold 3 ones this module will use.';
const TONES = { ok: 'chipGreen', warn: 'chipAmber', busy: 'chipBlue' };

const nameOf = p => p.suggestedName || p.organism || p.upid;
// Reference proteomes first, then the others, the excluded last; by name within each.
const kindOf = p => (p.isReference ? 0 : (p.excluded || /exclu/i.test(p.proteomeType || '') ? 2 : 1));
const KIND_TEXT = ['Reference', 'Other', 'Excluded'];

// A click on the row opens the card, unless it was on something that does its
// own thing or ended a text selection.
function opensCard(event) {
  if (event.target.closest('button, a, input, select, textarea, label')) return false;
  return !String(window.getSelection ? window.getSelection() : '');
}

// `statusFor(upid)` is what the library has of it, `sizeFor(row)` the size shown
// and sorted by ({ bytes, estimate }), `buttonFor(upid)` the download button's
// state; a button that would only repeat the status is left out.
function ProteomeList({ rows, runsOf, canCompute, statusFor, sizeFor, buttonFor, openUpid, onOpen, onDownload, forStaff }) {
  const table = useSortedRows(rows, {
    kind: p => `${kindOf(p)} ${nameOf(p)} ${p.strain || ''} ${p.upid}`.toLowerCase(),
    organism: p => `${nameOf(p)} ${p.strain || ''}`,
    upid: p => p.upid,
    reviewed: { value: reviewedOrder, type: 'number' },
    size: { value: p => sizeFor(p).bytes, type: 'number' },
    status: p => statusFor(p.upid).text
  }, { rememberAs: 'alphapulldown.library.list2', defaultSort: { column: 'kind', direction: 'asc' } });
  const open = upid => event => { if (opensCard(event)) onOpen(upid); };
  return (
    <div className={styles.tableWrapper}>
      <table className={styles.table}>
        <thead>
          <tr>
            <SortHeader table={table} column="organism">Organism</SortHeader>
            <SortHeader table={table} column="kind">Type</SortHeader>
            <SortHeader table={table} column="upid">Proteome</SortHeader>
            <SortHeader table={table} column="reviewed" label="Reviewed, unreviewed"><HelpTip tab="library" tipKey="reviewed_unreviewed">Reviewed, unreviewed</HelpTip></SortHeader>
            <SortHeader table={table} column="size" label="Size" className={styles.numeric}><HelpTip tab="library" tipKey="size" anchor="table">Size</HelpTip></SortHeader>
            <SortHeader table={table} column="status" label="Status"><HelpTip tab="library" tipKey="status" anchor="table">Status</HelpTip></SortHeader>
            <th aria-label="Download" />
          </tr>
        </thead>
        <tbody>
          {table.rows.map(p => {
            const status = statusFor(p.upid);
            const size = sizeFor(p);
            const choice = buttonFor(p.upid);
            const noted = p.error || (p.warnings && p.warnings.length > 0);
            const rowClass = `${own.proteomeRow}${openUpid === p.upid ? ` ${own.openRow}` : ''}`;
            return (
              <React.Fragment key={p.upid}>
                <tr className={rowClass} onClick={open(p.upid)} data-upid={p.upid}>
                  <td>
                    <button type="button" className={own.nameButton} onClick={() => onOpen(p.upid)} aria-haspopup="dialog">{nameOf(p)}</button>
                    {p.emblFeatures && <>{' '}<span className={own.emblMark} title={EMBL_NOTE}>EMBL</span></>}
                    {!p.suggestedName && p.strain ? <div className={styles.muted}>{`strain ${p.strain}`}</div> : null}
                  </td>
                  <td>{KIND_TEXT[kindOf(p)]}</td>
                  <td className={styles.mono}>{p.upid}</td>
                  <td>
                    {splitText(p.reviewedCount, p.unreviewedCount) || (p.error ? '' : 'not recorded')}
                    {p.reviewedCount > 0 && <div className={styles.muted}>{`${percentText(p.reviewedCount, p.proteinCount)} reviewed`}</div>}
                    {p.advice && p.advice.use && <div className={styles.muted} title={p.advice.text}>{`suggested set: ${p.advice.use === 'either' ? 'either' : p.advice.use}`}</div>}
                  </td>
                  <td className={styles.numeric}>
                    {size.bytes ? <>{formatBytes(size.bytes)} <span className={own.estimate}>{size.estimate ? 'estimate' : 'on disk'}</span></> : ''}
                  </td>
                  <td>
                    <span className={`${styles.chip} ${styles[TONES[status.tone]] || ''}`}>{status.text}</span>
                    {runsOf && runsOf(p.upid).slice(0, 1).map(run => <div key={run.id} className={styles.muted} data-progress>{progressText(run)}</div>)}
                  </td>
                  <td onClick={e => e.stopPropagation()}>
                    {choice.label !== status.text && <DownloadButton choice={choice} onClick={() => onDownload(p.upid)} forStaff={forStaff} />}
                    {canCompute && canCompute(p.upid) && (
                      <>
                        {' '}
                        <button type="button" className={styles.btnGray} disabled={runsOf(p.upid).some(isGoing)} onClick={() => onOpen(p.upid)}>
                          {runsOf(p.upid).some(isGoing) ? 'Computing features…' : 'Precompute features'}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
                {noted && (
                  <tr className={rowClass} onClick={open(p.upid)}>
                    <td colSpan={7}>
                      {p.error && <div className={styles.errorText}>{`UniProt did not answer for this one: ${p.error}`}</div>}
                      <ul className={own.warnList}>
                        {(p.warnings || []).map(w => <li key={w.code} className={own.warnItem}>{w.text}</li>)}
                      </ul>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default ProteomeList;
