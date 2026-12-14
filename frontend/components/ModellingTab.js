// The Modelling step: the best folds of a screen go through ABCFold with the
// engines the user chooses. First the screen is chosen (one of this bait's),
// then the shortlist and the modelling runs of that screen.
import React, { useEffect, useState } from 'react';
import Shortlist from './modelling/Shortlist';
import ModelRuns from './modelling/ModelRuns';
import styles from '../styles/SequencesTab.module.css';
import { usePageState } from '../utils/pageState';
import { HelpIcon } from '../utils/help';
import { formatDateTime } from '../utils/dates';

const message = err => err.response?.data?.error || err.message;

function ModellingTab({ coreApi, target, canEdit, onNavigate }) {
  const { api } = coreApi;
  const targetId = target ? target.id : null;
  const [screens, setScreens] = useState(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [screenId, setScreenId] = usePageState(`modelling:screen:${targetId}`, null, v => v === null || Number.isInteger(v));

  useEffect(() => {
    if (!targetId) return undefined;
    let alive = true;
    api.get(`/alphapulldown/targets/${targetId}/screens`)
      .then(res => { if (alive) { setScreens(res.data.screens); setError(''); } })
      .catch(err => { if (alive) setError(message(err)); });
    return () => { alive = false; };
  }, [api, targetId]);

  if (!target || target.status !== 'confirmed') {
    return <div className={styles.panel}><p>Confirm the bait first.</p></div>;
  }
  if (screens === null) return error ? <p className={styles.errorText}>{error}</p> : <p className={styles.muted}>Reading the screens…</p>;
  const usable = screens.filter(s => s.counts.done > 0);
  if (usable.length === 0) {
    return (
      <div className={styles.panel}>
        <p>No screen of this bait has a finished fold yet. Run the screen first.</p>
        {onNavigate && <button type="button" className={styles.btnBlue} onClick={() => onNavigate('alphapulldown')}>Go to the AlphaPulldown tab</button>}
      </div>
    );
  }
  const chosen = usable.find(s => s.id === screenId) || usable[0];
  return (
    <div className={styles.panel}>
      <h4 className={styles.sectionTitle}>Modelling with ABCFold <HelpIcon page="modelling" label="Help on the modelling step" /></h4>
      <label className={styles.controls}>
        <span>Screen</span>
        <select className={styles.select} value={chosen.id} onChange={e => setScreenId(Number(e.target.value))} aria-label="Screen to take the folds from">
          {usable.map(s => <option key={s.id} value={s.id}>{`${s.name} · ${formatDateTime(s.createdAt)}`}</option>)}
        </select>
      </label>
      <Shortlist key={`s${chosen.id}`} coreApi={coreApi} screen={chosen} canEdit={canEdit} onChanged={() => setVersion(v => v + 1)} />
      <ModelRuns key={`m${chosen.id}`} coreApi={coreApi} screen={chosen} others={usable.filter(s => s.id !== chosen.id)} canEdit={canEdit} shortlistVersion={version} />
    </div>
  );
}

export default ModellingTab;
