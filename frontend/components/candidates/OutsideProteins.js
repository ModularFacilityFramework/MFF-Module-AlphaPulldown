// Proteins from outside the bait's genome, added to the list by hand: a UniProt
// entry of any organism (a colicin, a toxin) or a pasted sequence. They are
// marked "outside the genome" in the screen's results and their features are
// made for this project alone.
import React, { useState } from 'react';
import shared from '../../styles/SequencesTab.module.css';
import { usePageState } from '../../utils/pageState';
import { count } from '../../utils/libraryFormat';
import { HelpTip } from '../../utils/help';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';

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
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const table = useSortedRows(list, {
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
      <p className={shared.hint}>
        A protein that is not in the genome&apos;s proteome (a colicin, a toxin of another species, a designed binder). It is screened like the others,
        marked &quot;outside the genome&quot; in the results, and its features are made for this project alone.
      </p>
      {problem && <p className={shared.errorText} role="alert">{problem}</p>}
      {!readOnly && (
        <>
          <div className={shared.controls}>
            <input className={shared.input} aria-label="UniProt accession" placeholder="UniProt accession, e.g. P00646" value={accession} onChange={e => setAccession(e.target.value)} />
            <button type="button" className={shared.btnGray} disabled={busy || !accession.trim() || full} onClick={lookUp}>{busy ? 'Looking...' : 'Look up'}</button>
            <HelpTip tab="baits" tipKey="outside_lookup" anchor="outside" />
          </div>
          {found && (
            <div className={shared.controls}>
              <span>{`${found.accession}: ${found.name || found.entry}, ${found.organism}, ${count(found.length)} residues`}</span>
              <button type="button" className={shared.btnBlue} onClick={addFound}>Add to the list</button>
            </div>
          )}
          <div className={shared.controls}>
            <input className={shared.input} aria-label="Name of the pasted protein" placeholder="Name of your own sequence" maxLength={60} value={name} onChange={e => setName(e.target.value)} />
          </div>
          <textarea className={shared.textarea} aria-label="Pasted sequence" placeholder="Paste a sequence (plain or FASTA)" rows={3} value={pasted} onChange={e => setPasted(e.target.value)} />
          <div className={shared.controls}>
            <button type="button" className={shared.btnGray} disabled={!pasted.trim() || full} onClick={addPasted}>Add the pasted sequence</button>
            <HelpTip tab="baits" tipKey="outside_paste" anchor="outside" />
          </div>
        </>
      )}
      {full && <p className={shared.hint}>{`A list holds at most ${MAX_OUTSIDE} proteins from outside the genome.`}</p>}
      {list.length > 0 && (
        <div className={shared.tableWrapper}>
          <HelpTip tab="baits" tipKey="outside_table" anchor="outside" />
          <table className={shared.table}>
            <thead>
              <tr>
                <SortHeader table={table} column="name">Name</SortHeader>
                <SortHeader table={table} column="accession">UniProt</SortHeader>
                <SortHeader table={table} column="organism">Organism</SortHeader>
                <SortHeader table={table} column="length" className={shared.numeric}>Residues</SortHeader>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {table.rows.map(p => (
                <tr key={p.sequence}>
                  <td title={p.description}>{p.name}</td>
                  <td className={shared.mono}>{p.accession}</td>
                  <td>{p.organism}</td>
                  <td className={shared.numeric}>{count(p.sequence.length)}</td>
                  <td>{!readOnly && <button type="button" className={shared.btnGray} onClick={() => onChange(list.filter(x => x.sequence !== p.sequence))}>Remove</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default OutsideProteins;
