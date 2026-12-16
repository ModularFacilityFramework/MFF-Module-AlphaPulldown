// The best folds of a screen, already loaded in the turnable model view: the
// ten best by interface ipTM, one chosen at a time. The view is the
// modelling tab's own.
import React, { useEffect, useState } from 'react';
import styles from '../../styles/SequencesTab.module.css';
import StructureView from '../modelling/StructureView';
import { usePageState } from '../../utils/pageState';
import { HelpIcon } from '../../utils/help';
import { formatScore } from '../../utils/screenPatterns';
import OpenInMoorhen, { extensionOf, moorhenName } from '../OpenInMoorhen';

const message = err => err.response?.data?.error || err.message;
const AT_ONCE = 3;
const label = (r, i) => `${i + 1}. ${r.candidate || `fold ${r.ord}`} (${r.pattern}) · interface ipTM ${formatScore(r.criteria.interfaceIptm)}`;

function BestModels({ coreApi, screen, best }) {
  const { api } = coreApi;
  const screenId = screen.id;
  const [models, setModels] = useState({});
  const [picked, setPicked] = usePageState(`summary:model:${screenId}`, null, v => v === null || Number.isInteger(v));
  const wanted = best.map(r => r.ord).join(',');

  useEffect(() => {
    let alive = true;
    const queue = wanted ? wanted.split(',').map(Number) : [];
    setModels({});
    const next = () => {
      const ord = queue.shift();
      if (ord === undefined || !alive) return Promise.resolve();
      return api.get(`/alphapulldown/screens/${screenId}/folds/${ord}/model`, { responseType: 'text', transformResponse: [d => d] })
        .then(res => { if (alive) setModels(m => ({ ...m, [ord]: { text: res.data } })); })
        .catch(err => { if (alive) setModels(m => ({ ...m, [ord]: { error: message(err) } })); })
        .then(next);
    };
    Array.from({ length: AT_ONCE }, next);
    return () => { alive = false; };
  }, [api, screenId, wanted]);

  if (best.length === 0) return <p className={styles.muted}>No finished fold has an interface ipTM to rank yet.</p>;
  const chosen = best.find(r => r.ord === picked) || best[0];
  const model = models[chosen.ord];
  const loaded = best.filter(r => models[r.ord] && models[r.ord].text).length;
  // the models already read, as files for Moorhen
  const fileOf = rows => Promise.resolve(rows.filter(r => models[r.ord] && models[r.ord].text).map(r => ({ name: `${moorhenName(screen.name, r.candidate || 'fold', r.ord)}.${extensionOf(models[r.ord].text)}`, text: models[r.ord].text })));
  return (
    <div data-best-models>
      <div className={styles.controls}>
        <label>Model{' '}
          <select className={styles.select} value={chosen.ord} onChange={e => setPicked(Number(e.target.value))} aria-label="Model shown">
            {best.map((r, i) => <option key={r.ord} value={r.ord}>{label(r, i)}</option>)}
          </select>
        </label>
        <span className={styles.hint}>{`${loaded} of ${best.length} models loaded`}</span>
        <OpenInMoorhen coreApi={coreApi} projectId={screen.scienceProjectId} disabled={!model || !model.text} label="Open this model in Moorhen" getFiles={() => fileOf([chosen])} />
        <OpenInMoorhen coreApi={coreApi} projectId={screen.scienceProjectId} disabled={loaded === 0} label={`Open the ${loaded} loaded in Moorhen`} getFiles={() => fileOf(best)} />
        <HelpIcon page="summary" anchor="models" label="Help on the models" />
      </div>
      {!model && <p className={styles.muted}>Reading the model…</p>}
      {model && model.error && <p className={styles.errorText}>{model.error}</p>}
      {model && model.text && <StructureView key={chosen.ord} text={model.text} rememberAs="alphapulldown.summary.structure" />}
    </div>
  );
}

export default BestModels;
