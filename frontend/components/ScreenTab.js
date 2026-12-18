// The AlphaPulldown step. First part: the features of the bait's chains and of
// a saved list of candidates. The proteins the shared library already has
// features for are used as they are; the missing ones are computed (by a job
// in the user's own name) and added to the same shared library, so nobody
// searches the same protein twice, the precompute included. Only ever touches
// core through the coreApi prop.
import React, { useCallback, useEffect, useState } from 'react';
import MsaTab from './MsaTab';
import ScreenPlanner from './screen/ScreenPlanner';
import ScreenRuns from './screen/ScreenRuns';
import styles from '../styles/SequencesTab.module.css';
import { usePageState } from '../utils/pageState';
import { HelpIcon } from '../utils/help';
import { count } from '../utils/libraryFormat';
import { READ_ONLY_REASON } from '../utils/access';

const message = err => err.response?.data?.error || err.message;

function ScreenTab({ coreApi, project, target, canEdit, onNavigate }) {
  const { api } = coreApi;
  const [lists, setLists] = useState(null);
  const [error, setError] = useState('');
  const [prepared, setPrepared] = useState(null); // { listId, ...counts } of the last sync
  const [preparing, setPreparing] = useState(false);
  const [newestId, setNewestId] = useState(null);
  const targetId = target ? target.id : null;
  // the chosen list is remembered per bait
  const [listId, setListId] = usePageState(`screen:list:${targetId}`, null, v => v === null || Number.isInteger(v));

  useEffect(() => {
    if (!targetId) return undefined;
    let alive = true;
    setLists(null);
    setPrepared(null);
    api.get(`/alphapulldown/targets/${targetId}/candidates`)
      .then(res => { if (alive) { setLists(res.data.lists); setError(''); } })
      .catch(err => { if (alive) setError(message(err)); });
    return () => { alive = false; };
  }, [api, targetId]);

  const chosen = lists && lists.find(l => l.id === listId) ? listId : (lists && lists.length > 0 ? lists[0].id : null);

  const prepare = useCallback(() => {
    if (!targetId || chosen === null || canEdit === false) return Promise.resolve();
    setPreparing(true);
    setError('');
    return api.post(`/alphapulldown/targets/${targetId}/screen/sequences`, { listId: chosen })
      .then(res => setPrepared({ listId: chosen, ...res.data }))
      .catch(err => { setPrepared(null); setError(message(err)); })
      .finally(() => setPreparing(false));
  }, [api, targetId, chosen, canEdit]);

  // Choosing a list (or opening the page) makes its proteins the run's proteins.
  useEffect(() => { prepare(); }, [prepare]);

  // Screens and runs already made are shown whatever else is missing: whoever reads the project sees them.
  if (!target || target.status !== 'confirmed') {
    return (
      <div className="mff-box">
        <p>Confirm the bait first.</p>
        {onNavigate && <button type="button" className="mff-btn mff-btn-primary mff-btn-small" onClick={() => onNavigate('target')}>Go to the Bait tab</button>}
        {target && <ScreenRuns key={target.id} coreApi={coreApi} target={target} newestId={newestId} canEdit={canEdit} />}
      </div>
    );
  }
  // the screens and runs made already show even when the saved lists cannot be read (and while they are read)
  if (lists === null) {
    return (
      <div className="mff-box">
        {error ? <p className="mff-danger-text">{error}</p> : <p className="mff-muted">Reading the saved lists…</p>}
        {project && <MsaTab key={`${project.id}:runs`} coreApi={coreApi} project={project} onChanged={prepare} canEdit={false} />}
        <ScreenRuns key={target.id} coreApi={coreApi} target={target} newestId={newestId} canEdit={canEdit} />
      </div>
    );
  }
  if (lists.length === 0) {
    return (
      <div className="mff-box">
        <p>Save a list of candidates first: the features are made for the bait and for the proteins of one saved list.</p>
        {onNavigate && <button type="button" className="mff-btn mff-btn-primary mff-btn-small" onClick={() => onNavigate('baits')}>Go to the Candidates tab</button>}
        {project && <MsaTab key={`${project.id}:runs`} coreApi={coreApi} project={project} onChanged={prepare} canEdit={false} />}
        <ScreenRuns key={target.id} coreApi={coreApi} target={target} newestId={newestId} canEdit={canEdit} />
      </div>
    );
  }

  return (
    <div className="mff-box">
      <h4 className={styles.sectionTitle}>Features of the bait and the candidates <HelpIcon page="alphapulldown" label="Help on the features" /></h4>
      <p className="mff-hint">
        The screen needs the sequence searches of the bait and of every candidate. Those the shared library already has are used as they are;
        the others are computed once and added to the library, for everybody.
      </p>
      <label className="mff-toolbar">
        <span>Candidates</span>
        <select className="mff-input" value={chosen} onChange={e => setListId(Number(e.target.value))} aria-label="Saved list of candidates">
          {lists.map(l => <option key={l.id} value={l.id}>{`${l.name} (${count(l.entries)})${l.madeFor && l.madeForId !== targetId ? `, made on bait ${l.madeFor}` : ''}`}</option>)}
        </select>
      </label>
      {error && <p className="mff-danger-text" role="alert">{error}</p>}
      {preparing && <p className="mff-muted">Looking at the proteins…</p>}
      {prepared && !preparing && (
        <p className="mff-muted" data-prepared>
          {`${count(prepared.baitChains)} bait chain${prepared.baitChains === 1 ? '' : 's'} and ${count(prepared.candidates)} candidates`}
          {prepared.ownSequences > 0 ? `; ${count(prepared.ownSequences)} sequence${prepared.ownSequences === 1 ? ' is' : 's are'} not a protein of the proteome as it is` : ''}.
        </p>
      )}
      {prepared && !preparing && project && <MsaTab key={`${project.id}:${prepared.listId}`} coreApi={coreApi} project={project} onChanged={prepare} canEdit={canEdit} />}
      {canEdit === false && project && <MsaTab key={`${project.id}:runs`} coreApi={coreApi} project={project} onChanged={prepare} canEdit={false} />}
      {prepared && !preparing && <ScreenPlanner key={`${target.id}:${prepared.listId}`} coreApi={coreApi} target={target} listId={prepared.listId} onStarted={setNewestId} />}
      {canEdit === false && <p className="mff-hint">{READ_ONLY_REASON}</p>}
      <ScreenRuns key={target.id} coreApi={coreApi} target={target} newestId={newestId} canEdit={canEdit} />
    </div>
  );
}

export default ScreenTab;
