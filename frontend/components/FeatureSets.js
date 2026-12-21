// The feature sets built from one proteome release: what they were built
// with, so a job that used them can be described in a methods section.
import React from 'react';
import { useSortedRows, SortHeader } from '../utils/sortableTable';
import { formatDate } from '../utils/dates';

function builtWith(set) {
  const sw = set.environment && set.environment.software;
  return sw ? `AlphaPulldown ${sw.alphapulldown}, AlphaFold 3 ${sw.alphafold3 || '?'}, JAX ${sw.jax || '?'}` : '';
}

// The databases as shown, each with its file's date.
function databaseList(set) {
  return set.environment ? set.environment.databases.map(d => `${d.name}${d.modified ? ` (${formatDate(d.modified)})` : ''}`).join('; ') : '';
}

function FeatureSets({ sets }) {
  const table = useSortedRows(sets, {
    key: { value: set => set.key, type: 'text' },
    method: { value: set => set.methodLabel || 'jackhmmer', type: 'text' },
    made: { value: set => set.createdAt, type: 'date' },
    proteins: { value: set => set.features, type: 'number' },
    cutoff: { value: set => set.maxTemplateDate, type: 'date' },
    software: builtWith,
    databases: databaseList
  }, { rememberAs: 'alphapulldown.library.feature-sets' });
  if (sets.length === 0) return <p className="mff-hint">No features built from this proteome yet.</p>;
  return (
    <div className="mff-table-wrap">
      <table className="mff-table">
        <thead>
          <tr><SortHeader table={table} column="key">Feature set</SortHeader><SortHeader table={table} column="method">MSA method</SortHeader><SortHeader table={table} column="made">Set made</SortHeader><SortHeader table={table} column="proteins" className="mff-num">Proteins</SortHeader><SortHeader table={table} column="cutoff">Template cut-off</SortHeader><SortHeader table={table} column="software">Built with</SortHeader><SortHeader table={table} column="databases">Databases</SortHeader></tr>
        </thead>
        <tbody>
          {table.rows.map(set => {
            const sw = set.environment && set.environment.software;
            return (
              <tr key={`${set.id}:${set.method || 'jackhmmer'}`}>
                <td className="mff-mono">{set.key}</td>
                <td>{set.methodLabel || 'jackhmmer'}</td>
                <td>{set.createdAt ? formatDate(set.createdAt) : ''}</td>
                <td className="mff-num">{set.features.toLocaleString('en-GB')}</td>
                <td>{set.maxTemplateDate ? formatDate(set.maxTemplateDate) : 'Each protein its own'}</td>
                <td>
                  {sw
                    ? `${builtWith(set)} (${formatDate(set.environment.capturedAt)})`
                    : 'Not recorded yet (the first job records it)'}
                </td>
                <td>{databaseList(set)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default FeatureSets;
