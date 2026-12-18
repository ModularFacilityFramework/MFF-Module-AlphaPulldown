// The lists saved in this bait's project: every list of the project made for
// this bait's genome can be used here, whichever bait it was made on.
import React from 'react';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { SearchBox, useSearchedRows } from '../../utils/searchBox';
import { count, splitText } from '../../utils/libraryFormat';
import { formatDateTime } from '../../utils/dates';

function SavedLists({ lists, baitId, openId, readOnly, busy, onOpen, onExport, onDelete }) {
  const search = useSearchedRows(lists, { rememberAs: 'alphapulldown.candidates.saved' });
  const table = useSortedRows(search.rows, {
    name: l => l.name,
    proteins: { value: l => l.entries, type: 'number' },
    release: l => l.release,
    saved: { value: l => l.updatedAt, type: 'date' }
  }, { rememberAs: 'alphapulldown.candidates.saved' });

  if (lists.length === 0) return <p className="mff-muted">No list saved in this project for this genome yet.</p>;
  return (
    <>
    <SearchBox search={search} placeholder="Search the saved lists" />
    <div className="mff-table-wrap">
      <table className="mff-table">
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
              <td>{list.name}{list.id === openId ? <span className="mff-muted"> (open)</span> : null}{list.madeFor && list.madeForId !== baitId ? <div className="mff-muted">{`Made on bait ${list.madeFor}`}</div> : null}{list.baitChanged ? <div className="mff-muted">The bait has changed since this was saved.</div> : null}</td>
              <td>{`${count(list.entries)}: ${splitText(list.reviewed, list.unreviewed)}`}</td>
              <td>{list.release.replace(/i$/, ' with isoforms')}</td>
              <td>{formatDateTime(list.updatedAt)}</td>
              <td>
                <button type="button" className="mff-btn mff-btn-small" disabled={busy} onClick={() => onOpen(list)}>Open</button>{' '}
                <button type="button" className="mff-btn mff-btn-small" onClick={() => onExport(list, 'csv')}>CSV</button>{' '}
                <button type="button" className="mff-btn mff-btn-small" onClick={() => onExport(list, 'fasta')}>FASTA</button>{' '}
                <button type="button" className="mff-btn mff-btn-small" onClick={() => onExport(list, 'methods')}>Methods</button>{' '}
                {!readOnly && <button type="button" className="mff-btn mff-btn-danger mff-btn-small" disabled={busy} onClick={() => onDelete(list)}>Delete</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

export default SavedLists;
