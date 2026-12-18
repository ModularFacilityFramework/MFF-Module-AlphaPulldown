// Proteins from outside the bait's genome, added to the list by hand: a UniProt
// entry of any organism (a colicin, a toxin) or a pasted sequence. They are
// marked "outside the genome" in the screen's results and their features are
// made for this project alone.
import React, { useState } from 'react';
import { useCoreApi, usePageState } from '../../utils/pageState';
import { count } from '../../utils/libraryFormat';
import { HelpTip } from '../../utils/help';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { SearchBox, useSearchedRows } from '../../utils/searchBox';

const ACCESSION = /^[A-Z][0-9][A-Z0-9]{3}[0-9]([A-Z][A-Z0-9]{2}[0-9])?(-\d+)?$/i;
const MAX_OUTSIDE = 200;
const errorText = err => err.response?.data?.error || err.message;

// The residues of a pasted sequence (a FASTA header, spaces and digits dropped); '' when it is not one.
export function pastedResidues(raw) {
  const body = String(raw || '').split(/\r?\n/).filter(line => !line.trim().startsWith('>')).join('');
  const letters = body.replace(/[\s\d*-]/g, '').toUpperCase();
  return /^[ACDEFGHIKLMNPQRSTVWYXBZUO]+$/.test(letters) && letters.length >= 5 && letters.length <= 5000 ? letters : '';
}

function OutsideProteins({ api, stateKey, list, onChange, readOnly }) {
  const [accession, setAccession] = usePageState(`${stateKey}:outside-accession`, '', v => typeof v === 'string');
  const [name, setName] = usePageState(`${stateKey}:outside-name`, '', v => typeof v === 'string');
  const [pasted, setPasted] = usePageState(`${stateKey}:outside-sequence`, '', v => typeof v === 'string');
  const { Dialog } = useCoreApi().ui;
  const [formOpen, setFormOpen] = usePageState(`${stateKey}:outside-form-open`, false, v => typeof v === 'boolean');
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const search = useSearchedRows(list, { rememberAs: 'alphapulldown.candidates.outside' });
  const table = useSortedRows(search.rows, {
    name: p => p.name,
    accession: p => p.accession || '',
    organism: p => p.organism || '',
    length: { value: p => p.sequence.length, type: 'number' }
  }, { rememberAs: 'alphapulldown.candidates.outside' });

  const full = list.length >= MAX_OUTSIDE;
  const add = item => {
    if (list.some(p => p.sequence === item.sequence)) { setProblem('That sequence is already in the list.'); return false; }
    onChange([...list, item]);
    setProblem('');
    setFormOpen(false);
    return true;
  };

  function lookUp() {
    const wanted = accession.trim().toUpperCase();
    if (!ACCESSION.test(wanted)) { setProblem('Not a UniProt accession (for example P00646).'); return; }
    setBusy(true);
    setProblem('');
    setFound(null);
    api.get(`/alphapulldown/uniprot/entry/${wanted}`)
      .then(res => setFound(res.data))
      .catch(err => setProblem(errorText(err)))
      .finally(() => setBusy(false));
  }

  function addFound() {
    if (!found) return;
    if (add({ name: found.gene || found.accession, accession: found.accession, description: found.name, organism: found.organism, sequence: found.sequence })) {
      setFound(null);
      setAccession('');
    }
  }

  function addPasted() {
    const sequence = pastedResidues(pasted);
    if (!sequence) { setProblem('That is not a protein sequence (5 to 5,000 letters).'); return; }
    if (!name.trim()) { setProblem('Give the protein a name.'); return; }
    if (add({ name: name.trim(), accession: '', description: '', organism: '', sequence })) {
      setName('');
      setPasted('');
    }
  }

  return (
    <div data-outside>
      <p className="mff-hint">
        A protein that is not in the genome&apos;s proteome (a colicin, a toxin of another species, a designed binder). It is screened like the others,
        marked &quot;outside the genome&quot; in the results, and its features are made for this project alone.
      </p>
      {!readOnly && (
        <div className="mff-toolbar">
          <button type="button" className="mff-btn mff-btn-primary" disabled={full} onClick={() => { setProblem(''); setFormOpen(true); }}>Add a protein</button>
        </div>
      )}
      {!readOnly && formOpen && (
        <Dialog title="Add a protein from outside the genome" onClose={() => setFormOpen(false)} width={760} actions={<button type="button" className="mff-btn" onClick={() => setFormOpen(false)}>Close</button>}>
          {problem && <p className="mff-danger-text" role="alert">{problem}</p>}
          <h4 className="mff-box-title">From UniProt</h4>
          <div className="mff-toolbar">
            <input className="mff-input" aria-label="UniProt accession" placeholder="UniProt accession, e.g. P00646" value={accession} onChange={e => setAccession(e.target.value)} />
            <button type="button" className="mff-btn" disabled={busy || !accession.trim() || full} onClick={lookUp}>{busy ? 'Looking...' : 'Look up'}</button>
            <HelpTip tab="baits" tipKey="outside_lookup" anchor="outside" />
          </div>
          {found && (
            <div className="mff-toolbar">
              <span>{`${found.accession}: ${found.name || found.entry}, ${found.organism}, ${count(found.length)} residues`}</span>
              <button type="button" className="mff-btn mff-btn-primary" onClick={addFound}>Add to the list</button>
            </div>
          )}
          <h4 className="mff-box-title">Your own sequence</h4>
          <div className="mff-toolbar">
            <input className="mff-input" aria-label="Name of the pasted protein" placeholder="Name of your own sequence" maxLength={60} value={name} onChange={e => setName(e.target.value)} />
          </div>
          <textarea className="mff-input mff-input-block mff-mono" aria-label="Pasted sequence" placeholder="Paste a sequence (plain or FASTA)" rows={3} value={pasted} onChange={e => setPasted(e.target.value)} />
          <div className="mff-toolbar">
            <button type="button" className="mff-btn" disabled={!pasted.trim() || full} onClick={addPasted}>Add the pasted sequence</button>
            <HelpTip tab="baits" tipKey="outside_paste" anchor="outside" />
          </div>
        </Dialog>
      )}
      {full && <p className="mff-hint">{`A list holds at most ${MAX_OUTSIDE} proteins from outside the genome.`}</p>}
      {list.length > 0 && (
        <>
        <SearchBox search={search} placeholder="Search the proteins" />
        <div className="mff-table-wrap">
          <HelpTip tab="baits" tipKey="outside_table" anchor="outside" />
          <table className="mff-table">
            <thead>
              <tr>
                <SortHeader table={table} column="name">Name</SortHeader>
                <SortHeader table={table} column="accession">UniProt</SortHeader>
                <SortHeader table={table} column="organism">Organism</SortHeader>
                <SortHeader table={table} column="length" className="mff-num">Residues</SortHeader>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {table.rows.map(p => (
                <tr key={p.sequence}>
                  <td title={p.description}>{p.name}</td>
                  <td className="mff-mono">{p.accession}</td>
                  <td>{p.organism}</td>
                  <td className="mff-num">{count(p.sequence.length)}</td>
                  <td>{!readOnly && <button type="button" className="mff-btn mff-btn-small" onClick={() => onChange(list.filter(x => x.sequence !== p.sequence))}>Remove</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}

export default OutsideProteins;
