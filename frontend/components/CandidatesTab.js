// Candidates tab. A shell for now: the tab exists but opens only once the
// selected Bait (in code and storage still "target") is confirmed
// (AlphaPulldownTab keeps it locked until then). Picking the candidates from
// the Bait's genome is the next step.
import React from 'react';
import styles from '../styles/TargetTab.module.css';
import shared from '../styles/SequencesTab.module.css';
import { HelpTip } from '../utils/help';

function CandidatesTab({ target, onNavigate }) {
  if (!target || target.status !== 'confirmed') {
    return (
      <div className={styles.locked}>
        <p>Confirm the bait first. The candidates are picked from the bait&apos;s genome, so this tab opens once the bait is confirmed.</p>
        {onNavigate && <button type="button" className={shared.btnBlue} onClick={() => onNavigate('target')}>Go to the Bait tab</button>}
      </div>
    );
  }
  return (
    <div className={shared.panel}>
      <h3 className={shared.panelTitle}>{`Candidates for ${target.name}`}</h3>
      <p className={shared.hint}>{`The bait is confirmed${target.genome ? ` (genome ${target.genome})` : ''}. Picking the candidates from its genome comes next.`}</p>
      {target.genome && target.genomeSplit && <p className={shared.hint}>{`Starting proteome: ${target.genomeSplit}. `}<HelpTip tab="baits" tipKey="starting_proteome" anchor="what-you-see" /></p>}
    </div>
  );
}

export default CandidatesTab;
