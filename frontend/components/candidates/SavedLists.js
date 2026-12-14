// The lists saved in this bait's project: every list of the project made for
// this bait's genome can be used here, whichever bait it was made on.
import React from 'react';
import shared from '../../styles/SequencesTab.module.css';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { count, splitText } from '../../utils/libraryFormat';
import { formatDateTime } from '../../utils/dates';

function SavedLists({ lists, baitId, openId, readOnly, busy, onOpen, onExport, onDelete }) {
  const table = useSortedRows(lists, {
    name: l => l.name,
    proteins: { value: l => l.entries, type: 'number' },
    release: l => l.release,
    saved: { value: l => l.updatedAt, type: 'date' }
  }, { rememberAs: 'alphapulldown.candidates.saved' });

  if (lists.length === 0) return <p className={shared.muted}>No list saved in this project for this genome yet.</p>;
  return (
    <div className={shared.tableWrapper}>
      <table className={shared.table}>
        <thead>
          <tr>
            <SortHeader table={table} column="name" label="Name">Name</SortHeader>
            <SortHeader table={table} column="proteins" label="Proteins">Proteins</SortHeader>
            <SortHeader table={table} column="release" label="UniProt release">UniProt release</SortHeader>
            <SortHeader table={table} column="saved" label="Saved">Saved</SortHeader>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map(list => (
            <tr key={list.id} data-list={list.id}>
              <td>{list.name}{list.id === openId ? <span className={shared.muted}> (open)</span> : null}{list.madeFor && list.madeForId !== baitId ? <div className={shared.muted}>{`Made on bait ${list.madeFor}`}</div> : null}{list.baitChanged ? <div className={shared.muted}>The bait has changed since this was saved.</div> : null}</td>
              <td>{`${count(list.entries)}: ${splitText(list.reviewed, list.unreviewed)}`}</td>
              <td>{list.release.replace(/i$/, ' with isoforms')}</td>
              <td>{formatDateTime(list.updatedAt)}</td>
              <td>
                <button type="button" className={shared.btnGray} disabled={busy} onClick={() => onOpen(list)}>Open</button>{' '}
                <button type="button" className={shared.btnGray} onClick={() => onExport(list, 'csv')}>CSV</button>{' '}
                <button type="button" className={shared.btnGray} onClick={() => onExport(list, 'fasta')}>FASTA</button>{' '}
                <button type="button" className={shared.btnGray} onClick={() => onExport(list, 'methods')}>Methods</button>{' '}
                {!readOnly && <button type="button" className={shared.btnRed} disabled={busy} onClick={() => onDelete(list)}>Delete</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default SavedLists;
