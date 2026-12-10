// The proteome table of the Library tab: one row each for what is always
// listed, what the library holds and what a search found. Clicking a row opens
// its ID card. Warnings stay under the row; they never stop a download.
import React from 'react';
import { useSortedRows, SortHeader } from '../utils/sortableTable';
import { formatBytes, percentText, splitText } from '../utils/libraryFormat';
import DownloadButton from './DownloadButton';
import { reviewedOrder, kindOf, kindOrder, KIND_TEXT } from '../utils/proteomeRows';
import styles from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';
import { HelpTip } from '../utils/help';
import { isGoing, progressText } from '../utils/featureRuns';
import { legendFor, tagsOf } from '../utils/proteomeWarningTags';

const EMBL_NOTE = 'EMBL has precomputed features for it. They are AlphaFold 2 features: they do not replace the AlphaFold 3 ones this module will use.';
const TONES = { ok: 'chipGreen', warn: 'chipAmber', busy: 'chipBlue' };

const nameOf = p => p.suggestedName || p.organism || p.upid;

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
    kind: p => kindOrder(p, nameOf(p)),
    organism: p => `${nameOf(p)} ${p.strain || ''}`,
    upid: p => p.upid,
    reviewed: { value: reviewedOrder, type: 'number' },
    size: { value: p => sizeFor(p).bytes, type: 'number' },
    status: p => statusFor(p.upid).text
  }, { rememberAs: 'alphapulldown.library.list2', defaultSort: { column: 'kind', direction: 'asc' } });
  const open = upid => event => { if (opensCard(event)) onOpen(upid); };
  const legend = legendFor(rows);
  // Two proteomes of one species have the same name: each says which it is.
  const sameName = new Map();
  rows.forEach(p => sameName.set(nameOf(p), (sameName.get(nameOf(p)) || 0) + 1));
  return (
    <div className={styles.tableWrapper}>
      {legend.length > 0 && (
        <p className={styles.hint} data-warning-legend>
          {'Marks under a name (point at one for what it says of that proteome): '}
          {legend.map((item, i) => <React.Fragment key={item.code}>{i > 0 ? ' ' : ''}<strong>{item.label}</strong>{` - ${item.note}`}</React.Fragment>)}
        </p>
      )}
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
            const noted = !!p.error;
            const tags = tagsOf(p);
            const rowClass = `${own.proteomeRow}${openUpid === p.upid ? ` ${own.openRow}` : ''}`;
            return (
              <React.Fragment key={p.upid}>
                <tr className={rowClass} onClick={open(p.upid)} data-upid={p.upid}>
                  <td>
                    <button type="button" className={own.nameButton} onClick={() => onOpen(p.upid)} aria-haspopup="dialog">{nameOf(p)}</button>
                    {p.emblFeatures && <>{' '}<span className={own.emblMark} title={EMBL_NOTE}>EMBL</span></>}
                    {(!p.suggestedName || sameName.get(nameOf(p)) > 1) && p.strain ? <div className={styles.muted}>{`strain ${p.strain}`}</div> : null}
                    {sameName.get(nameOf(p)) > 1 && (
                      <div className={styles.muted}>{`one of ${sameName.get(nameOf(p))} proteomes of this species${p.proteinCount ? `, ${p.proteinCount} proteins` : ''}`}</div>
                    )}
                    {tags.length > 0 && (
                      <div className={own.warnTags}>
                        {tags.map(t => <span key={t.code} className={own.warnTag} title={t.text}>{t.label}</span>)}
                      </div>
                    )}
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
