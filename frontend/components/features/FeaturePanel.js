// In a proteome's ID window: what precomputing its features would cost, the
// start, stop and resume buttons, and the run itself.
import React, { useCallback, useEffect, useState } from 'react';
import shared from '../../styles/SequencesTab.module.css';
import own from '../../styles/LibraryTab.module.css';
import FeatureDetail from './FeatureDetail';
import DayInput from '../DayInput';
import { count, formatBytes } from '../../utils/libraryFormat';
import { formatDate } from '../../utils/dates';
import { duration, isGoing, STATE_WORDS } from '../../utils/featureRuns';
import { saveFile } from '../../utils/candidates';
import { usePageState } from '../../utils/pageState';
import { HelpIcon } from '../../utils/help';

const POLL_MS = 8000;
const URL = '/alphapulldown/feature-runs';
const errorText = err => err.response?.data?.error || err.message;

// proteomeId: the release's proteome file; run: its run's summary or null.
// onChanged: the list of runs should be read again.
function FeaturePanel({ api, proteomeId, run, readOnly, onChanged }) {
  const [scope, setScope] = usePageState('features:scope', 'all', v => v === 'all' || v === 'reviewed');
  // The template date the user chose for this proteome; none = the default.
  const [dates, setDates] = usePageState('features:templates', {}, v => !!v && typeof v === 'object');
  const chosen = dates[proteomeId] || '';
  const asked = /^\d{4}-\d{2}-\d{2}$/.test(chosen) ? chosen : '';
  const choose = value => setDates(all => ({ ...all, [proteomeId]: value }));
  const [preview, setPreview] = useState(null);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const runId = run ? run.id : null;
  const going = isGoing(detail || run);

  const loadDetail = useCallback(() => {
    if (!runId) return Promise.resolve();
    return api.get(`${URL}/${runId}`).then(res => setDetail(res.data)).catch(err => setError(errorText(err)));
  }, [api, runId]);
  useEffect(() => { loadDetail(); }, [loadDetail]);
  useEffect(() => {
    if (!going) return undefined;
    const timer = window.setInterval(loadDetail, POLL_MS);
    return () => window.clearInterval(timer);
  }, [going, loadDetail]);

  const state = detail ? detail.state : '';
  useEffect(() => {
    let live = true;
    setPreview(null);
    api.get(`${URL}/preview`, { params: asked ? { proteomeId, scope, templates: asked } : { proteomeId, scope } })
      .then(res => { if (live) setPreview(res.data); })
      .catch(err => { if (live) setError(errorText(err)); });
    return () => { live = false; };
  }, [api, proteomeId, scope, state, asked]);

  function act(request) {
    setBusy(true);
    setError('');
    request()
      .then(res => { if (res.data && res.data.problem) setError(res.data.problem); })
      .catch(err => setError(errorText(err)))
      .then(() => Promise.all([onChanged(), loadDetail()]))
      .finally(() => setBusy(false));
  }
  // The date shown is the date sent: what was previewed is what is started.
  const start = sample => act(() => api.post(URL, { proteomeId, scope, sample, templates: preview.maxTemplateDate }));
  const download = () => api.get(`${URL}/${runId}/log`).then(res => saveFile(res.data)).catch(err => setError(errorText(err)));

  const e = preview && preview.estimate;
  const wrongDate = chosen !== '' && !asked;
  const blocked = readOnly || busy || going || wrongDate || !preview || preview.problems.length > 0;

  return (
    <div className={own.cardPanel} data-features>
      <h4 className={shared.sectionTitle}>Precompute features (MSA and templates) <HelpIcon page="library" anchor="precompute" label="Help on precomputing features" /></h4>
      {error && <div className="mff-error">{error}</div>}
      <p>
        <label><input type="radio" name="feature-scope" checked={scope === 'all'} onChange={() => setScope('all')} disabled={going} /> all proteins</label>{' '}
        <label><input type="radio" name="feature-scope" checked={scope === 'reviewed'} onChange={() => setScope('reviewed')} disabled={going} /> reviewed only</label>
      </p>
      {!preview && !error && <p className="mff-muted">Working out what there is to do...</p>}
      {preview && (
        <div className={own.cardGrid} data-preview>
          <span className={own.cardLabel}>Proteins</span>
          <span>{`${count(preview.total)}, ${count(preview.done)} already done, ${count(preview.reused)} found in other feature sets (copied, not searched again), ${count(preview.toDo)} to search (${count(preview.reviewed)} of ${count(preview.entries)} entries are reviewed)`}</span>
          <span className={own.cardLabel}>Time (estimate)</span>
          <span>{`about ${duration(e.secondsPerProtein)} per protein${e.timeBasis === 'guess' ? ' (a rough guess: nothing has been measured here yet)' : ' (from earlier runs here)'}; about ${duration(e.wallSeconds)} in all with ${count(e.atOnce)} at once; ${count(e.cpuHours)} CPU-hours`}</span>
          <span className={own.cardLabel}>Disk (estimate)</span>
          <span>{`${formatBytes(e.bytes)}${e.sizeBasis === 'guess' ? ' (a rough guess)' : ''}`}</span>
          <span className={own.cardLabel}>Jobs</span>
          <span>{`${count(preview.jobs)}, ${preview.cpusPerJob} CPUs and ${preview.memory} each, partition ${preview.partition} (lowest priority: other jobs go first)${preview.cpusFree === null ? '' : `; ${count(preview.cpusFree)} CPUs free now`}; run as the facility's service account`}</span>
          <span className={own.cardLabel}>Templates up to</span>
          <span>
            <DayInput id="alphapulldown-features-templates" label="Templates up to" value={chosen || preview.maxTemplateDate} onChange={choose} disabled={going} />{' '}
            {chosen !== '' && <button type="button" className="mff-btn mff-btn-small" onClick={() => choose('')} disabled={going}>Use the default</button>}
            {chosen === '' && preview.templatesFrom === 'existing' && <span className="mff-muted">the date of the features already there; another date starts a separate set</span>}
            {chosen === '' && preview.templatesFrom === 'today' && <span className="mff-muted">today, for the proteins searched now; those already done keep theirs</span>}
          </span>
        </div>
      )}
      {wrongDate && <div className="mff-warning">Write the template date as day, month and year (DD/MM/YYYY).</div>}
      {preview && preview.problems.map(p => <div key={p} className="mff-warning">{p}</div>)}
      <p>
        <button type="button" className="mff-btn mff-btn-primary mff-btn-small" disabled={blocked || preview.toDo + preview.reused === 0} onClick={() => start(null)}>
          {going ? 'Running…' : !preview ? 'Precompute' : preview.toDo === 0 && preview.reused > 0 ? `Copy ${count(preview.reused)} proteins` : `Precompute ${count(preview.toDo)} proteins`}
        </button>{' '}
        <button type="button" className="mff-btn mff-btn-small" disabled={blocked} onClick={() => start(20)}>Timing test (20 proteins)</button>{' '}
        {detail && going && <button type="button" className="mff-btn mff-btn-danger mff-btn-small" disabled={readOnly || busy || state === 'stopping' || !detail.canStop} onClick={() => act(() => api.post(`${URL}/${runId}/stop`))}>Stop</button>}
        {detail && !going && state !== 'finished' && <button type="button" className="mff-btn mff-btn-small" disabled={readOnly || busy} onClick={() => act(() => api.post(`${URL}/${runId}/resume`))}>Resume (missing and failed only)</button>}
      </p>
      {detail && (
        <>
          <h4 className={shared.sectionTitle}>{`Last run: ${STATE_WORDS[detail.state] || detail.state}${detail.maxTemplateDate ? `, templates up to ${formatDate(detail.maxTemplateDate)}` : ''}`}</h4>
          <FeatureDetail run={detail} onDownload={download} />
        </>
      )}
    </div>
  );
}

export default FeaturePanel;
