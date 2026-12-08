// The chromosome or plasmid filter as one compact button ("Chromosomes: all" or
// "Chromosomes: 2 of 5") that opens a popup with the checklist and the counts,
// so nothing takes room on the page until it is clicked. The ticked ones live in
// the definition (kept per user with the other filters); the popup's open state
// is not kept.
import React, { useEffect, useRef, useState } from 'react';
import shared from '../../styles/SequencesTab.module.css';
import styles from '../../styles/CandidatesTab.module.css';
import { count } from '../../utils/libraryFormat';
import { HelpTip } from '../../utils/help';
import { stepText } from './Section';

const UNPLACED = 'unplaced';

function ChromosomePicker({ replicons, definition, change, result }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const live = id => (result && result.chromosomes ? result.chromosomes.list.find(c => c.id === id) : null);
  const unplaced = result && result.chromosomes ? result.chromosomes.unplaced : 0;
  const choices = [...replicons.map(r => r.id), ...(unplaced > 0 || definition.chromosome.ids.includes(UNPLACED) ? [UNPLACED] : [])];
  // a remembered replicon this genome does not have is not counted
  const ticked = definition.chromosome.ids.filter(id => choices.includes(id));
  const active = definition.chromosome.on && ticked.length > 0;
  const set = ids => change('chromosome', { ids, on: ids.length > 0 });
  const toggleOne = (id, on) => set(on ? [...ticked.filter(x => x !== id), id] : ticked.filter(x => x !== id));

  useEffect(() => {
    if (!open) return undefined;
    const outside = e => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const escape = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);

  const step = active && result ? result.steps.find(s => s.key === 'chromosome') : null;
  return (
    <div className={styles.chromosomeBox} ref={box}>
      <button type="button" className={`${shared.btnGray} ${active ? styles.chromosomeOn : ''}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        {`Chromosomes: ${active ? `${ticked.length} of ${choices.length}` : 'all'} ${open ? '▴' : '▾'}`}
      </button>
      {step && <span className={styles.sectionCount}>{stepText(step)}</span>}
      {open && (
        <div className={styles.chromosomePopup} role="dialog" aria-label="Chromosomes and plasmids">
          <p className={shared.muted}>
            <HelpTip tab="baits" tipKey="chromosome" anchor="chromosome">Only proteins on the ticked ones stay</HelpTip>
            {'. The count is the proteins the other filters leave on each.'}
          </p>
          {choices.map(id => {
            const r = replicons.find(x => x.id === id);
            const counted = id === UNPLACED ? unplaced : (live(id) || {}).candidates;
            return (
              <div key={id} className={styles.row}>
                <label>
                  <input type="checkbox" checked={ticked.includes(id)} onChange={e => toggleOne(id, e.target.checked)} />
                  {` ${id === UNPLACED ? 'Not placed on the genome' : id}`}
                </label>
                <span className={shared.muted}>
                  {[r ? `${count(r.length)} bp${r.circular ? ', circular' : ''}` : '', r ? `${count(r.genes)} genes` : '', counted === undefined ? '' : `${count(counted)} proteins now`].filter(Boolean).join(' · ')}
                </span>
              </div>
            );
          })}
          <div className={styles.row}>
            <button type="button" className={shared.btnGray} onClick={() => set(choices)}>Tick all</button>
            <button type="button" className={shared.btnGray} onClick={() => set([])}>All (no filter)</button>
            <button type="button" className={shared.btnBlue} onClick={() => setOpen(false)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default ChromosomePicker;
