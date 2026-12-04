// The feature sets built from one proteome release: what they were built
// with, so a job that used them can be described in a methods section.
import React from 'react';
import { useSortedRows, SortHeader } from '../utils/sortableTable';
import { formatDate } from '../utils/dates';
import styles from '../styles/SequencesTab.module.css';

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
    proteins: { value: set => set.features, type: 'number' },
    cutoff: { value: set => set.maxTemplateDate, type: 'date' },
    software: builtWith,
    databases: databaseList
  }, { rememberAs: 'alphapulldown.library.feature-sets' });
  if (sets.length === 0) return <p className={styles.hint}>No features built from this proteome yet. Building them belongs to the AlphaPulldown step, which is not available yet.</p>;
  return (
    <div className={styles.tableWrapper}>
      <table className={styles.table}>
        <thead>
          <tr><SortHeader table={table} column="key">Feature set</SortHeader><SortHeader table={table} column="proteins" className={styles.numeric}>Proteins</SortHeader><SortHeader table={table} column="cutoff">Template cut-off</SortHeader><SortHeader table={table} column="software">Built with</SortHeader><SortHeader table={table} column="databases">Databases</SortHeader></tr>
        </thead>
        <tbody>
          {table.rows.map(set => {
            const sw = set.environment && set.environment.software;
            return (
              <tr key={set.id}>
                <td className={styles.mono}>{set.key}</td>
                <td className={styles.numeric}>{set.features.toLocaleString('en-GB')}</td>
                <td>{formatDate(set.maxTemplateDate)}</td>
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
