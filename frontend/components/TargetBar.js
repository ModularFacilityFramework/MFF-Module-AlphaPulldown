// Bait selector under the project bar: a project holds one or many baits (in
// code and storage still "targets"). Choosing "New bait" starts a blank draft
// that is saved from the Bait tab.
import React, { useEffect, useRef, useState } from 'react';
import shared from '../styles/SequencesTab.module.css';
import styles from '../styles/TargetTab.module.css';
import { HelpTip } from '../utils/help';

export const NEW_TARGET = 'new';

const baitLabel = t => `${t.name || `Bait ${t.id}`} (${t.status})`;

// One line per recognised protein: accession, gene, protein name, organism.
export function proteinLine(p) {
  return [p.accession, p.gene, p.protein, p.organism].filter(Boolean).join(' · ');
}

// The bait chooser: a large list, each bait with its name, its status and,
// when its sequences are recognised, what they are (all of it from what was
// stored with the bait, nothing fetched here).
function BaitPicker({ id, targets, value, canCreate, onChange }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef(null);
  const items = [...targets.map(t => ({ value: t.id, target: t })), ...(canCreate ? [{ value: NEW_TARGET, target: null }] : [])];
  const current = items.find(i => i.value === value);

  useEffect(() => {
    if (!open) return undefined;
    const away = e => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  function choose(item) {
    setOpen(false);
    onChange(item.value);
  }
  function key(e) {
    if (e.key === 'Escape') { setOpen(false); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { setActive(Math.max(0, items.indexOf(current))); setOpen(true); return; }
      setActive(a => Math.min(items.length - 1, Math.max(0, a + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if ((e.key === 'Enter' || e.key === ' ') && open && items[active]) {
      e.preventDefault();
      choose(items[active]);
    }
  }
  function lines(item) {
    return item.target ? (item.target.proteins || []) : [];
  }

  return (
    <div className={styles.baitPicker} ref={box}>
      <button
        type="button" id={id} className={`${shared.select} ${styles.baitButton}`}
        aria-haspopup="listbox" aria-expanded={open}
        onClick={() => { setActive(Math.max(0, items.indexOf(current))); setOpen(o => !o); }}
        onKeyDown={key}
      >
        <span className={styles.baitName}>{current ? (current.target ? baitLabel(current.target) : '+ New bait') : 'Choose a bait'}</span>
        {current && lines(current).length > 0 && <span className={styles.baitDetail}>{lines(current).map(proteinLine).join('  |  ')}</span>}
      </button>
      {open && (
        <ul className={styles.baitList} role="listbox" aria-labelledby={id}>
          {items.map((item, i) => (
            <li
              key={item.value} role="option" aria-selected={item.value === value}
              className={`${styles.baitOption} ${i === active ? styles.baitActive : ''} ${item.value === value ? styles.baitChosen : ''}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(item)}
            >
              <span className={styles.baitName}>{item.target ? baitLabel(item.target) : '+ New bait'}</span>
              {lines(item).map(p => <span key={p.accession} className={styles.baitDetail}>{proteinLine(p)}</span>)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TargetBar({ targets, targetId, readOnly, canCreate, onSelect, onDelete }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = typeof targetId === 'number' ? targets.find(t => t.id === targetId) : null;

  function remove() {
    setBusy(true);
    setError('');
    onDelete(current.id)
      .then(() => setConfirming(false))
      .catch(err => setError(err.response?.data?.error || err.message))
      .finally(() => setBusy(false));
  }

  return (
    <div className={`${shared.controls} ${styles.targetBar}`}>
      <label className={shared.checkboxField} htmlFor="alphapulldown-target"><HelpTip tab="target" tipKey="bait" anchor="choosing-a-bait">Bait</HelpTip></label>
      <BaitPicker
        id="alphapulldown-target" targets={targets} value={targetId} canCreate={!readOnly && canCreate}
        onChange={v => { setConfirming(false); onSelect(v === NEW_TARGET ? NEW_TARGET : Number(v)); }}
      />
      {current && (
        <span className={`${shared.chip} ${current.status === 'confirmed' ? shared.chipGreen : shared.chipAmber}`}>
          {current.status === 'confirmed' ? 'confirmed' : 'draft'}
        </span>
      )}
      {current && !readOnly && (confirming ? (
        <>
          <button type="button" className={shared.btnRed} onClick={remove} disabled={busy}>{busy ? 'Deleting...' : 'Really delete this bait?'}</button>
          <button type="button" className={shared.btnGray} onClick={() => setConfirming(false)} disabled={busy}>Cancel</button>
        </>
      ) : <button type="button" className={shared.btnGray} onClick={() => setConfirming(true)}>Delete bait</button>)}
      {error && <span className={shared.errorText}>{error}</span>}
    </div>
  );
}

export default TargetBar;
