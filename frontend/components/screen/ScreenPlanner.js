// Choosing what to fold: the stoichiometry patterns, the size limit and the
// options, with the plan the server works out (how many folds, how big, what is
// missing) shown before anything starts. All choices are remembered per bait.
import React, { useEffect, useState } from 'react';
import styles from '../../styles/SequencesTab.module.css';
import { useCoreApi, usePageState } from '../../utils/pageState';
import { HelpIcon } from '../../utils/help';
import MsaMethodSelect, { useMsaMethod } from '../MsaMethodSelect';
import { count } from '../../utils/libraryFormat';
import { DEFAULT_CHOICES, estimateText, patternsOf, validChoices } from '../../utils/screenPatterns';

const DEFAULT_OPTIONS = { seeds: 1, diffusionSamples: 5, recycles: 10 };
const DEFAULT_MAX_RESIDUES = 3500;
const message = err => err.response?.data?.error || err.message;
const asNumber = text => (text === '' ? '' : Number(text));

function ScreenPlanner({ coreApi, target, listId, onStarted }) {
  const { api } = coreApi;
  const { Dialog } = useCoreApi().ui;
  const targetId = target.id;
  const [choices, setChoices] = usePageState(`screen:choices:${targetId}`, DEFAULT_CHOICES, validChoices);
  const [options, setOptions] = usePageState(`screen:options:${targetId}`, DEFAULT_OPTIONS, v => !!v && Number.isInteger(v.seeds));
  const [predictor, setPredictor] = usePageState(`screen:predictor:${targetId}`, 'alphafold3', v => v === 'alphafold3' || v === 'multimer');
  const [maxResidues, setMaxResidues] = usePageState(`screen:max-residues:${targetId}`, DEFAULT_MAX_RESIDUES, v => Number.isInteger(v));
  const [moreOpen, setMoreOpen] = usePageState(`screen:options-open:${targetId}`, false, v => typeof v === 'boolean');
  const [formOpen, setFormOpen] = usePageState(`screen:form-open:${targetId}`, false, v => typeof v === 'boolean');
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const msaMethod = useMsaMethod(api);

  const patterns = patternsOf(choices);
  const request = JSON.stringify({ listId, patterns, options, predictor, maxResidues });

  useEffect(() => {
    if (!formOpen) return undefined;
    let alive = true;
    setPlan(null);
    const timer = setTimeout(() => {
      api.post(`/alphapulldown/targets/${targetId}/screens/preview`, JSON.parse(request))
        .then(res => { if (alive) { setPlan(res.data); setError(''); } })
        .catch(err => { if (alive) { setPlan(null); setError(message(err)); } });
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [api, targetId, request, formOpen]);

  const start = () => {
    setStarting(true);
    setError('');
    api.post(`/alphapulldown/targets/${targetId}/screens`, { ...JSON.parse(request), msaMethod: msaMethod.method })
      .then(res => { setFormOpen(false); onStarted(res.data.id); })
      .catch(err => setError(message(err)))
      .finally(() => setStarting(false));
  };

  const set = patch => setChoices({ ...choices, ...patch });
  const setFree = (at, patch) => set({ free: choices.free.map((f, i) => (i === at ? { ...f, ...patch } : f)) });
  const blocked = !plan || plan.problems.length > 0 || starting;

  return (
    <div>
      <div className="mff-box-head"><h4 className="mff-box-title">What to fold <HelpIcon page="alphapulldown" anchor="screen" label="Help on the screen" /></h4></div>
      <div className="mff-toolbar">
        <button type="button" className="mff-btn mff-btn-primary" onClick={() => setFormOpen(true)}>Plan a screen...</button>
      </div>
      {formOpen && (
        <Dialog
          title="What to fold"
          onClose={() => setFormOpen(false)}
          width={1000}
          actions={(
            <>
              <button type="button" className="mff-btn" onClick={() => setFormOpen(false)}>Cancel</button>
              <button type="button" className="mff-btn mff-btn-primary" disabled={blocked || patterns.length === 0} onClick={start}>{starting ? 'Starting…' : 'Start the screen'}</button>
            </>
          )}
        >
      <p className="mff-hint">
        {`Each candidate is folded with the bait by ${predictor === 'multimer' ? 'AlphaFold-Multimer' : 'AlphaFold 3'}, using the features above.`} Choose how many copies of each to fold together.
        Folds of different sizes are compared on their interface scores, not on the whole-complex score.
      </p>
      <label className="mff-check">
        <input type="checkbox" checked={choices.asDefined} onChange={e => set({ asDefined: e.target.checked })} />
        <span>The bait as defined in the Bait tab, with one copy of the candidate</span>
      </label>
      <label className="mff-check">
        <input type="checkbox" checked={choices.baitMonomer} onChange={e => set({ baitMonomer: e.target.checked })} />
        <span>Every bait chain once, with one copy of the candidate (cheap first look; it can make chimeric pairs)</span>
      </label>
      <div className="mff-toolbar">
        <label className="mff-check">
          <input type="checkbox" checked={choices.candidateOligomer.on} onChange={e => set({ candidateOligomer: { ...choices.candidateOligomer, on: e.target.checked } })} />
          <span>The bait as defined, with the candidate as an oligomer of</span>
        </label>
        <input
          className={`mff-input ${styles.inputNarrow}`} type="number" min="2" max="50" aria-label="Copies of the candidate"
          value={choices.candidateOligomer.copies} disabled={!choices.candidateOligomer.on}
          onChange={e => set({ candidateOligomer: { ...choices.candidateOligomer, copies: asNumber(e.target.value) } })}
        />
        <span>copies</span>
      </div>
      <div className="mff-toolbar">
        <label className="mff-check">
          <input type="checkbox" checked={choices.mixed.on} onChange={e => set({ mixed: { ...choices.mixed, on: e.target.checked } })} />
          <span>A mixed oligomer of</span>
        </label>
        <input
          className={`mff-input ${styles.inputNarrow}`} type="number" min="2" max="50" aria-label="Total copies of the mixed oligomer"
          value={choices.mixed.total} disabled={!choices.mixed.on}
          onChange={e => set({ mixed: { ...choices.mixed, total: asNumber(e.target.value) } })}
        />
        <span>chains in all: every split between bait and candidate, with the same-size bait-only and candidate-only controls (one kind of bait chain only)</span>
      </div>
      {choices.free.map((f, i) => (
        <div className="mff-toolbar" key={i}>
          <span>Bait chains x</span>
          <input className={`mff-input ${styles.inputNarrow}`} type="number" min="1" max="50" aria-label="Bait copies" value={f.bait} onChange={e => setFree(i, { bait: asNumber(e.target.value) })} />
          <span>and candidate x</span>
          <input className={`mff-input ${styles.inputNarrow}`} type="number" min="1" max="50" aria-label="Candidate copies" value={f.candidate} onChange={e => setFree(i, { candidate: asNumber(e.target.value) })} />
          <button type="button" className="mff-btn" onClick={() => set({ free: choices.free.filter((_, k) => k !== i) })}>Remove</button>
        </div>
      ))}
      <p><button type="button" className="mff-btn" onClick={() => set({ free: [...choices.free, { bait: 1, candidate: 1 }] })}>Add exact numbers of copies</button></p>

      <p>
        <button type="button" className="mff-btn" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>{moreOpen ? 'Hide' : 'Show'} size limit and prediction options</button>
      </p>
      {moreOpen && (
        <div className="mff-toolbar">
          <label>
            Predictor{' '}
            <select className="mff-input" aria-label="Predictor" value={predictor} onChange={e => setPredictor(e.target.value)}>
              <option value="alphafold3">AlphaFold 3</option>
              <option value="multimer">AlphaFold-Multimer (experimental)</option>
            </select>
          </label>
          <HelpIcon page="alphapulldown" anchor="predictor" label="Help on the predictor" />
          <MsaMethodSelect state={msaMethod} />
          <label>Largest fold (residues in all) <input className={`mff-input ${styles.inputNarrow}`} type="number" min="500" max="8000" value={maxResidues} onChange={e => setMaxResidues(asNumber(e.target.value))} /></label>
          <label>{predictor === 'multimer' ? 'Predictions per model' : 'Seeds'} <input className={`mff-input ${styles.inputNarrow}`} type="number" min="1" max="20" value={options.seeds} onChange={e => setOptions({ ...options, seeds: asNumber(e.target.value) })} /></label>
          {predictor === 'alphafold3' && <label>Samples per seed <input className={`mff-input ${styles.inputNarrow}`} type="number" min="1" max="20" value={options.diffusionSamples} onChange={e => setOptions({ ...options, diffusionSamples: asNumber(e.target.value) })} /></label>}
          <label>Recycles <input className={`mff-input ${styles.inputNarrow}`} type="number" min="1" max="20" value={options.recycles} onChange={e => setOptions({ ...options, recycles: asNumber(e.target.value) })} /></label>
        </div>
      )}

      {predictor === 'multimer' && (
        <p className="mff-hint" data-multimer-note>
          Experimental: AlphaFold-Multimer reads AlphaFold 2 features, which are made here from the AlphaFold 3 searches you already have (no new search, no templates).
          It has not yet been compared with AlphaFold 2 run on its own searches, and it runs all five models for each fold.
        </p>
      )}
      {error && <p className="mff-danger-text" role="alert">{error}</p>}
      {!plan && !error && <p className="mff-muted">Working out the folds…</p>}
      {plan && (
        <div data-plan>
          <p>
            <strong>{`${count(plan.summary.toRun)} folds to run`}</strong>
            {plan.candidates > 0 ? ` for ${count(plan.candidates)} candidates` : ''}
            {plan.summary.controls > 0 ? `, ${count(plan.summary.controls)} of them controls` : ''}
            {plan.summary.tooBig > 0 ? `; ${count(plan.summary.tooBig)} above ${count(plan.maxResidues)} residues are skipped` : ''}
            {plan.summary.largest > 0 ? `. The largest has ${count(plan.summary.largest)} residues` : ''}
            {plan.batches > 0 ? `. ${count(plan.batches)} GPU job${plan.batches === 1 ? '' : 's'} on partition ${plan.partition}` : ''}.
          </p>
          {plan.estimate && <p className="mff-muted" data-estimate>{estimateText(plan.estimate)}</p>}
          {plan.problems.map(p => <div key={p} className="mff-warning">{p}</div>)}
          {plan.sample.length > 0 && (
            <p className="mff-muted">{`First folds: ${plan.sample.slice(0, 4).map(s => `${s.spec} (${count(s.residues)})`).join('; ')}`}</p>
          )}
        </div>
      )}
        </Dialog>
      )}
    </div>
  );
}

export default ScreenPlanner;
