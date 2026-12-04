// A table of UniProt proteomes (the suggested list, or search results): what
// each is, how big, and the plain-words warnings. Warnings inform; they never
// stop a download.
import React from 'react';
import { useSortedRows, SortHeader } from '../utils/sortableTable';
import { formatBytes, count, percentText, splitText, releaseText } from '../utils/libraryFormat';
import { downloadChoice, heldReleases } from '../utils/releaseState';
import styles from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';

function DownloadButton({ choice, onClick, forAnyProject }) {
  return forAnyProject(
    <button type="button" className={choice.disabled ? styles.btnGray : styles.btnGreen} onClick={onClick} disabled={choice.disabled}>
      {choice.label}
    </button>
  );
}

function bytesNumber(p) {
  return p.estimatedBytes || 0;
}

// `held` is the library listing and `currentRelease` UniProt's release now:
// they say what is held today, even for a search kept from an earlier visit.
function ProteomeList({ rows, tableKey, suggested, held, currentRelease, isoforms, openUpid, onOpen, onDownload, forAnyProject }) {
  const releasesOf = p => (held || []).filter(h => h.upid === p.upid).map(h => h.release);
  const table = useSortedRows(rows, {
    organism: p => p.suggestedName || `${p.organism} ${p.strain || ''}`,
    upid: p => p.upid,
    reference: p => (p.isReference ? 'Reference' : 'Not reference'),
    proteins: { value: p => p.proteinCount, type: 'number' },
    reviewed: { value: p => p.reviewedCount, type: 'number' },
    busco: { value: p => (p.busco ? p.busco.score : null), type: 'number' },
    assembly: p => p.assemblyId,
    size: { value: bytesNumber, type: 'number' },
    library: { value: p => releasesOf(p).length, type: 'number' }
  }, { rememberAs: tableKey });
  return (
    <div className={styles.tableWrapper}>
      <table className={styles.table}>
        <thead>
          <tr>
            <SortHeader table={table} column="organism">Organism</SortHeader>
            <SortHeader table={table} column="upid">Proteome</SortHeader>
            <SortHeader table={table} column="reference">Status</SortHeader>
            <SortHeader table={table} column="proteins" className={styles.numeric}>Proteins</SortHeader>
            <SortHeader table={table} column="reviewed" className={styles.numeric}>Reviewed, unreviewed</SortHeader>
            <SortHeader table={table} column="busco" className={styles.numeric}>BUSCO</SortHeader>
            <SortHeader table={table} column="assembly">Assembly</SortHeader>
            <SortHeader table={table} column="size" className={styles.numeric}>Download</SortHeader>
            <SortHeader table={table} column="library">In the library</SortHeader>
            <th />
          </tr>
        </thead>
        <tbody>
          {table.rows.map(p => (
            <React.Fragment key={p.upid}>
              <tr>
                <td>
                  {p.suggestedName || p.organism}
                  {!p.suggestedName && p.strain ? <div className={styles.muted}>{`strain ${p.strain}`}</div> : null}
                  {suggested && (
                    <div className={styles.muted}>
                      {p.emblFeatures ? 'EMBL has precomputed features for it (AlphaFold 2 features: they do not replace the AlphaFold 3 ones built here)' : 'No EMBL precomputed features'}
                    </div>
                  )}
                </td>
                <td className={styles.mono}>{p.upid}</td>
                <td>
                  {p.error ? <span className={`${styles.chip} ${styles.chipAmber}`}>not read</span> : (
                    <span className={`${styles.chip} ${p.isReference ? styles.chipGreen : styles.chipAmber}`}>{p.isReference ? 'Reference' : (p.proteomeType || 'Not reference')}</span>
                  )}
                </td>
                <td className={styles.numeric}>{count(p.proteinCount)}</td>
                <td className={styles.numeric}>
                  {splitText(p.reviewedCount, p.unreviewedCount)}
                  {p.reviewedCount > 0 && <div className={styles.muted}>{`${percentText(p.reviewedCount, p.proteinCount)} reviewed`}</div>}
                  {p.advice && p.advice.use && <div className={styles.muted} title={p.advice.text}>{`suggested set: ${p.advice.use === 'either' ? 'either' : p.advice.use}`}</div>}
                </td>
                <td className={styles.numeric}>{p.busco ? `${p.busco.score}%` : ''}</td>
                <td className={styles.mono}>{p.assemblyId}</td>
                <td className={styles.numeric}>
                  {p.estimatedBytes ? <>{formatBytes(p.estimatedBytes)} <span className={own.estimate}>estimate</span></> : ''}
                </td>
                <td>{releasesOf(p).length > 0 ? releasesOf(p).map(releaseText).join(', ') : 'no'}</td>
                <td>
                  <button type="button" className={styles.btnBlue} onClick={() => onOpen(openUpid === p.upid ? null : p.upid)}>
                    {openUpid === p.upid ? 'Hide card' : 'ID card'}
                  </button>
                  {' '}
                  <DownloadButton
                    choice={downloadChoice(heldReleases(held, p.upid), currentRelease, isoforms)}
                    onClick={() => onDownload(p.upid)}
                    forAnyProject={forAnyProject}
                  />
                </td>
              </tr>
              {(p.error || (p.warnings && p.warnings.length > 0)) && (
                <tr>
                  <td colSpan={10}>
                    {p.error && <div className={styles.errorText}>{`UniProt did not answer for this one: ${p.error}`}</div>}
                    <ul className={own.warnList}>
                      {(p.warnings || []).map(w => <li key={w.code} className={own.warnItem}>{w.text}</li>)}
                    </ul>
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default ProteomeList;
