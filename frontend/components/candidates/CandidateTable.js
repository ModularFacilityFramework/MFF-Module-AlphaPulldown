// The candidate proteins themselves, sortable, each with why it is there.
import React from 'react';
import shared from '../../styles/SequencesTab.module.css';
import styles from '../../styles/CandidatesTab.module.css';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { SearchBox, useSearchedRows } from '../../utils/searchBox';
import { count, statusText } from '../../utils/libraryFormat';
import { positionText, relationText } from '../../utils/candidates';
import { usePageState } from '../../utils/pageState';
import { HelpTip } from '../../utils/help';
import { setsText } from '../MsaMethodSelect';

const SHOWN = 200;

function CandidateTable({ rows, readOnly, onRemove }) {
  const search = useSearchedRows(rows, { rememberAs: 'alphapulldown.candidates.list' });
  const table = useSortedRows(search.rows, {
    protein: r => r.name,
    gene: r => r.gene,
    locusTag: r => r.locusTag,
    position: { value: r => (r.position ? r.position.order : null), type: 'number' },
    reviewed: r => (r.reviewed ? 'reviewed' : 'unreviewed'),
    length: { value: r => r.length, type: 'number' },
    location: r => r.location,
    function: r => r.function,
    why: r => r.why.join('; '),
    sets: r => setsText(r.msaSets)
  }, { rememberAs: 'alphapulldown.candidates.list' });
  const [all, setAll] = usePageState('candidates:show-all', false, v => typeof v === 'boolean');
  const shown = all ? table.rows : table.rows.slice(0, SHOWN);

  return (
    <>
      <SearchBox search={search} placeholder="Search the candidates" />
      <div className="mff-table-wrap">
        <table className="mff-table">
          <thead>
            <tr>
              <SortHeader table={table} column="protein" label="Protein">Protein</SortHeader>
              <SortHeader table={table} column="gene" label="Gene">Gene</SortHeader>
              <SortHeader table={table} column="locusTag" label="Locus tag"><HelpTip tab="baits" tipKey="locus_tag" anchor="list">Locus tag</HelpTip></SortHeader>
              <SortHeader table={table} column="position" label="Position"><HelpTip tab="baits" tipKey="position" anchor="list">Position</HelpTip></SortHeader>
              <SortHeader table={table} column="reviewed" label="Reviewed">Reviewed</SortHeader>
              <SortHeader table={table} column="length" label="Length" className="mff-num">Length</SortHeader>
              <SortHeader table={table} column="location" label="Location">Location</SortHeader>
              <SortHeader table={table} column="function" label="Function">Function</SortHeader>
              <SortHeader table={table} column="why" label="Why included"><HelpTip tab="baits" tipKey="why" anchor="list">Why included</HelpTip></SortHeader>
              <SortHeader table={table} column="sets" label="MSA sets">MSA sets</SortHeader>
              {!readOnly && <th><span className={styles.hidden}>Remove</span></th>}
            </tr>
          </thead>
          <tbody>
            {shown.map(r => (
              <tr key={r.accession} data-accession={r.accession}>
                <td>{r.name}<div className="mff-muted">{r.accession}{r.isBait ? ' · the bait' : ''}</div></td>
                <td>{r.gene}</td>
                <td className="mff-mono">{r.locusTag}</td>
                <td>{r.position ? <>{positionText(r.position)}<div className="mff-muted">{relationText(r.relation)}</div></> : <span className="mff-muted">not placed</span>}</td>
                <td>{statusText(r.reviewed)}</td>
                <td className="mff-num">{count(r.length)}</td>
                <td className={styles.wrap}>{r.location}{r.helices > 0 ? <div className="mff-muted">{`${r.helices} transmembrane helices`}</div> : null}{r.signal ? <div className="mff-muted">signal peptide</div> : null}</td>
                <td className={styles.wrap} title={r.function}>{r.function.length > 140 ? `${r.function.slice(0, 140)}…` : r.function}</td>
                <td className={styles.wrap}>{r.why.map(w => <div key={w}>{w}</div>)}</td>
                <td>{setsText(r.msaSets)}</td>
                {!readOnly && <td><button type="button" className="mff-btn mff-btn-small" aria-label={`Remove ${r.gene || r.accession}`} onClick={() => onRemove(r.accession)}>Remove</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.rows.length > SHOWN && (
        <div className={shared.pager}>
          <span>{`Showing ${count(shown.length)} of ${count(table.rows.length)}`}</span>
          <button type="button" className="mff-btn" onClick={() => setAll(!all)}>{all ? `Show the first ${SHOWN}` : 'Show all'}</button>
        </div>
      )}
    </>
  );
}

export default React.memo(CandidateTable);
