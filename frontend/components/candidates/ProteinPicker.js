// Finds a protein of the proteome by a few letters of its gene, locus tag,
// accession or name.
import React, { useEffect, useState } from 'react';
import shared from '../../styles/SequencesTab.module.css';
import styles from '../../styles/CandidatesTab.module.css';
import { statusText } from '../../utils/libraryFormat';

function ProteinPicker({ api, base, label, buttonText, onPick, chosen }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState(null);

  useEffect(() => {
    if (query.trim().length < 2) {
      setFound(null);
      return undefined;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      api.get(`${base}/search`, { params: { kind: 'proteins', q: query } })
        .then(res => { if (live) setFound(res.data.proteins); })
        .catch(() => { if (live) setFound([]); });
    }, 300);
    return () => { live = false; window.clearTimeout(timer); };
  }, [api, base, query]);

  return (
    <div>
      <input className={`mff-input ${shared.inputWide}`} aria-label={label} placeholder={label} value={query} onChange={e => setQuery(e.target.value)} />
      {found && found.length === 0 && <p className="mff-muted">No protein of this proteome matches.</p>}
      {found && found.length > 0 && (
        <ul className={styles.found}>
          {found.map(p => (
            <li key={p.accession}>
              <button type="button" className="mff-btn mff-btn-small" disabled={chosen.includes(p.accession)} onClick={() => onPick(p.accession)}>
                {chosen.includes(p.accession) ? 'Chosen' : buttonText}
              </button>
              <span>{[p.gene, p.locusTag, p.accession].filter(Boolean).join(' · ')} — {p.name} <span className="mff-muted">({statusText(p.reviewed)})</span></span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default ProteinPicker;
