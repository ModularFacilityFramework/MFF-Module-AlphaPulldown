// One filter or part of the Candidates tab that opens and closes, with its
// switch and the count left after it.
import React from 'react';
import shared from '../../styles/SequencesTab.module.css';
import styles from '../../styles/CandidatesTab.module.css';
import { splitText, count } from '../../utils/libraryFormat';
import { HelpIcon } from '../../utils/help';

export function stepText(step) {
  if (!step) return '';
  const left = `${count(step.count)} left: ${splitText(step.reviewed, step.unreviewed)}`;
  return step.evidence ? `${left} (${count(step.evidence.curated)} on curated, ${count(step.evidence.automatic)} on automatic annotation)` : left;
}

// on / onSwitch: left out for a part with nothing to switch. disabled: why the
// filter cannot be used on this proteome.
function Section({ id, title, anchor, open, onToggle, on, onSwitch, disabled, summary, children }) {
  return (
    <div className={`${styles.section} ${on ? styles.sectionOn : ''}`} data-section={id}>
      <div className={styles.sectionHead}>
        {onSwitch && (
          <input type="checkbox" aria-label={`Use: ${title}`} checked={!!on && !disabled} disabled={!!disabled} onChange={e => onSwitch(e.target.checked)} />
        )}
        <button type="button" className={styles.sectionToggle} aria-expanded={open} onClick={onToggle}>
          {open ? '▾ ' : '▸ '}{title}
        </button>
        {anchor && <HelpIcon page="baits" anchor={anchor} label={`Help on ${title}`} />}
        {summary && <span className={styles.sectionCount}>{summary}</span>}
      </div>
      {disabled && <p className={shared.muted}>{disabled}</p>}
      {open && !disabled && <div className={styles.sectionBody}>{children}</div>}
    </div>
  );
}

export default Section;
