// The keywords, GO terms, InterPro and Pfam entries and families found in the
// proteome, searched and ticked into the function filter.
import React, { useEffect, useState } from 'react';
import shared from '../../styles/SequencesTab.module.css';
import styles from '../../styles/CandidatesTab.module.css';
import { count } from '../../utils/libraryFormat';

const KINDS = { keyword: 'keyword', go: 'GO', interpro: 'InterPro', pfam: 'Pfam', family: 'family' };
const same = (a, b) => a.type === b.type && a.id === b.id;

function TermPicker({ api, base, query, onQuery, terms, onChange }) {
  const [found, setFound] = useState(null);

  useEffect(() => {
    if (query.trim().length < 2) {
      setFound(null);
      return undefined;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      api.get(`${base}/search`, { params: { kind: 'terms', q: query } })
        .then(res => { if (live) setFound(res.data.terms); })
        .catch(() => { if (live) setFound([]); });
    }, 300);
    return () => { live = false; window.clearTimeout(timer); };
  }, [api, base, query]);

  return (
    <div>
      {terms.length > 0 && (
        <div className={styles.chips}>
          {terms.map(term => (
            <span key={`${term.type} ${term.id}`} className="mff-chip">
              {KINDS[term.type]}: {term.label || term.id}
              <button type="button" className={styles.chipRemove} aria-label={`Remove term ${term.label || term.id}`} onClick={() => onChange(terms.filter(t => !same(t, term)))}>×</button>
            </span>
          ))}
        </div>
      )}
      <input className={`mff-input ${shared.inputWide}`} aria-label="Find a term" placeholder="Find a keyword, GO term, InterPro or Pfam entry" value={query} onChange={e => onQuery(e.target.value)} />
      {found && found.length === 0 && <p className="mff-muted">No term of this proteome matches.</p>}
      {found && found.length > 0 && (
        <ul className={styles.found}>
          {found.map(term => {
            const on = terms.some(t => same(t, term));
            return (
              <li key={`${term.type} ${term.id}`}>
                <button type="button" className="mff-btn mff-btn-small" disabled={on} onClick={() => onChange([...terms, { type: term.type, id: term.id, label: term.label }])}>{on ? 'Added' : 'Add'}</button>
                <span>{KINDS[term.type]}: {term.label}{term.id !== term.label ? ` (${term.id})` : ''} <span className="mff-muted">{count(term.count)} proteins, {count(term.reviewed)} reviewed</span></span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default TermPicker;
