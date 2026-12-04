// A table of UniProt proteomes (the suggested list, or search results): what
// each is, how big, and the plain-words warnings. Warnings inform; they never
// stop a download.
import React from 'react';
import { useSortedRows, SortHeader } from '../utils/sortableTable';
import { formatBytes, count, percentText, splitText, releaseText } from '../utils/libraryFormat';
import DownloadButton from './DownloadButton';
import styles from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';
import { HelpTip } from '../utils/help';

function bytesNumber(p) {
  return p.estimatedBytes || 0;
}

// `held` is the library listing: it says what is held today, even for a search
// kept from an earlier visit. `buttonFor(upid)` is the download button's state.
function ProteomeList({ rows, tableKey, suggested, held, buttonFor, openUpid, onOpen, onDownload, forAnyProject }) {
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
            <SortHeader table={table} column="reference" label="Status"><HelpTip tab="library" tipKey="status">Status</HelpTip></SortHeader>
            <SortHeader table={table} column="proteins" label="Proteins" className={styles.numeric}><HelpTip tab="library" tipKey="proteins">Proteins</HelpTip></SortHeader>
            <SortHeader table={table} column="reviewed" label="Reviewed, unreviewed" className={styles.numeric}><HelpTip tab="library" tipKey="reviewed_unreviewed">Reviewed, unreviewed</HelpTip></SortHeader>
            <SortHeader table={table} column="busco" label="BUSCO" className={styles.numeric}><HelpTip tab="library" tipKey="busco">BUSCO</HelpTip></SortHeader>
            <SortHeader table={table} column="assembly" label="Assembly"><HelpTip tab="library" tipKey="assembly">Assembly</HelpTip></SortHeader>
            <SortHeader table={table} column="size" label="Download" className={styles.numeric}><HelpTip tab="library" tipKey="size" anchor="download">Download</HelpTip></SortHeader>
            <SortHeader table={table} column="library" label="In the library"><HelpTip tab="library" tipKey="in_library">In the library</HelpTip></SortHeader>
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
                      {p.emblFeatures ? 'EMBL has precomputed features for it (AlphaFold 2 features: they do not replace the AlphaFold 3 ones this module will use)' : 'No EMBL precomputed features'}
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
                  <DownloadButton choice={buttonFor(p.upid)} onClick={() => onDownload(p.upid)} forAnyProject={forAnyProject} />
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
