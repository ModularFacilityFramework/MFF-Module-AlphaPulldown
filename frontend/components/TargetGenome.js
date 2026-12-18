// The genome (source organism) of the bait: the UniProt proteome the chains
// should come from, and that the candidates will later be picked from. The user
// may propose one (a name, a taxon id or a proteome id) and the app searches;
// the app can also suggest the organisms of the chains' UniProt entries. The
// user chooses.
import React, { useState } from 'react';
import { usePageState } from '../utils/pageState';
import { SortHeader, useSortedRows } from '../utils/sortableTable';
import { formatDate } from '../utils/dates';
import { count, releaseText, splitText } from '../utils/libraryFormat';
import { KIND_TEXT, kindOf, kindOrder, narrowedHits } from '../utils/proteomeRows';
import { useProteomeSearch } from '../utils/proteomeSearch';
import ProteomeSearchSummary from './ProteomeSearchSummary';
import shared from '../styles/SequencesTab.module.css';
import styles from '../styles/TargetTab.module.css';

function describeLibrary(held) {
  if (!held || held.length === 0) return 'not in the shared library yet';
  return `in the shared library (${held.map(releaseText).join('; ')})`;
}

function TargetGenome({ api, stateKey, genome, chains, readOnly, onChoose }) {
  const [text, setText] = usePageState(`${stateKey}:genome-search`, '');
  const [via, setVia] = useState('search');
  const search = useProteomeSearch(api, `${stateKey}:genome-searched`);
  const { found: hits, finding: busy, error } = search;
  // What was found, narrowed by what is typed in the box now.
  const items = narrowedHits(hits, text);

  const found = useSortedRows(items, {
    kind: item => kindOrder(item, item.organism),
    upid: item => item.upid,
    organism: item => item.organism,
    taxon: { value: item => item.taxId, type: 'number' },
    proteins: { value: item => item.proteinCount, type: 'number' },
    reviewed: { value: item => item.reviewedCount, type: 'number' },
    library: item => describeLibrary(item.inLibrary)
  }, { rememberAs: 'alphapulldown.target.genome-search2', defaultSort: { column: 'kind', direction: 'asc' } });

  function run(query, source) {
    setVia(source);
    return search.search(query);
  }

  function find(e) {
    e.preventDefault();
    if (text.trim()) run(text.trim(), /^UP\d{9}$/i.test(text.trim()) ? 'upid' : 'search');
  }

  // The organisms of the chains started from a UniProt ID.
  const taxa = [...new Set(chains.map(c => c.info && c.info.taxId).filter(Boolean))];

  function suggest() {
    if (taxa.length === 0) return;
    setText(String(taxa[0]));
    run(String(taxa[0]), 'suggestion');
  }

  function choose(item) {
    onChoose({
      upid: item.upid, organism: item.organism, taxId: item.taxId, input: text.trim(), via,
      proteinCount: item.proteinCount, reviewedCount: item.reviewedCount, unreviewedCount: item.unreviewedCount
    });
    search.clear();
  }

  return (
    <div>
      {!genome && <p className="mff-hint">No genome yet. Chains can only be confirmed as coming from a genome once there is one.</p>}
      {genome && (
        <div className={styles.genomeCard}>
          <strong>{genome.organism}</strong>
          {` - proteome ${genome.upid}, taxon ${genome.taxId}`}
          {genome.proteomeType ? `, ${genome.proteomeType.toLowerCase()}` : ''}
          {genome.genomeAssembly && genome.genomeAssembly.id ? `, genome assembly ${genome.genomeAssembly.id}` : ''}
          {genome.chosenAt ? ` (chosen ${formatDate(genome.chosenAt)})` : ''}
        </div>
      )}

      {!readOnly && (
        <>
          <form className="mff-toolbar" onSubmit={find}>
            <input
              className={`mff-input ${shared.inputWide}`}
              type="text"
              placeholder="Organism name, taxon id or proteome id (UP...)"
              value={text}
              onChange={e => setText(e.target.value)}
            />
            <button type="submit" className="mff-btn mff-btn-primary mff-btn-small" disabled={busy || !text.trim()}>{busy ? 'Searching...' : 'Search genomes'}</button>
            {taxa.length > 0 && (
              <button type="button" className="mff-btn mff-btn-small" onClick={suggest} disabled={busy}>Suggest from my chains</button>
            )}
          </form>
          {error && <p className="mff-danger-text">{error}</p>}
          <ProteomeSearchSummary found={hits} shown={items.length} finding={busy} onMore={search.more} />
          {hits && (
            <div className="mff-table-wrap">
              {items.length === 0 ? <p className="mff-empty">No proteome found.</p> : (
                <table className="mff-table">
                  <thead><tr><th /><SortHeader table={found} column="kind">Type</SortHeader><SortHeader table={found} column="upid">Proteome</SortHeader><SortHeader table={found} column="organism">Organism</SortHeader><SortHeader table={found} column="taxon">Taxon</SortHeader><SortHeader table={found} column="proteins" className="mff-num">Proteins</SortHeader><SortHeader table={found} column="reviewed">Reviewed, unreviewed</SortHeader><SortHeader table={found} column="library">Shared library</SortHeader></tr></thead>
                  <tbody>
                    {found.rows.map(item => (
                      <tr key={item.upid}>
                        <td><button type="button" className="mff-btn mff-btn-primary mff-btn-small" onClick={() => choose(item)}>Use</button></td>
                        <td>{KIND_TEXT[kindOf(item)]}</td>
                        <td className="mff-mono">{item.upid}</td>
                        <td>{item.organism}</td>
                        <td>{item.taxId}</td>
                        <td className="mff-num">{count(item.proteinCount)}</td>
                        <td>{splitText(item.reviewedCount, item.unreviewedCount)}</td>
                        <td>{describeLibrary(item.inLibrary)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </>
      )}

    </div>
  );
}

export default TargetGenome;
