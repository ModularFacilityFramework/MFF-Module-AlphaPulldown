// Redo templates: the facility's feature sets that hold features made before
// the PDB files last changed. Only the template part is computed again; the
// sequence searches are kept. It is a precompute run, so its details are also
// on the Library tab.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SortHeader, useSortedRows } from '../utils/sortableTable';
import { count } from '../utils/libraryFormat';
import { formatDateTime } from '../utils/dates';
import { proteinsLine, jobsLine } from '../utils/featureRuns';
import { HelpIcon } from '../utils/help';

const BUSY_MS = 15000;
const message = err => err.response?.data?.error || err.message;
const going = set => set.state === 'running' || set.state === 'stopping';

function Sets({ sets, updating, busy, locked, onRedo, onStop }) {
  const table = useSortedRows(sets, {
    organism: s => s.organism,
    featureSet: s => s.featureSet,
    features: { value: s => s.features, type: 'number' },
    older: { value: s => s.older, type: 'number' },
    state: s => s.state
  }, { rememberAs: 'alphapulldown.databases.templates' });
  const columns = [['organism', 'Proteome'], ['featureSet', 'Feature set'], ['features', 'Features'], ['older', 'Older than the PDB files'], ['state', 'Now']];
  return (
    <div className="mff-table-wrap">
      <table className="mff-table">
        <thead>
          <tr>
            {columns.map(([key, label]) => <SortHeader key={key} table={table} column={key} label={label}>{label}</SortHeader>)}
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map(s => (
            <tr key={s.runId} data-set={s.featureSet}>
              <td>{s.organism || s.upid}</td>
              <td className="mff-mono">{s.featureSet}</td>
              <td>{count(s.features)}</td>
              <td>{count(s.older)}</td>
              <td>
                {going(s) ? (
                  <>
                    <div>{s.mode === 'templates' ? 'redoing templates' : 'precomputing features'}{s.state === 'stopping' ? ', stopping' : ''}</div>
                    <div className="mff-muted">{proteinsLine(s)}</div>
                    <div className="mff-muted">{jobsLine(s)}</div>
                  </>
                ) : s.mode === 'templates' && (
                  <>
                    <div>{`templates ${s.state}`}</div>
                    <div className="mff-muted">{proteinsLine(s)}</div>
                  </>
                )}
                {s.problem && <div className="mff-danger-text">{s.problem}</div>}
              </td>
              <td>
                {going(s) ? (
                  // a precompute is stopped where it is run, on the Library tab
                  s.mode === 'templates' && (
                    <>
                      <button type="button" className="mff-btn mff-btn-danger mff-btn-small" disabled={locked || busy || s.state === 'stopping'} title="Cancels the jobs still waiting; the running ones finish." onClick={() => onStop(s, false)}>Cancel not running</button>{' '}
                      <button type="button" className="mff-btn mff-btn-danger mff-btn-small" disabled={locked || busy} title="Cancels every job, the running ones too." onClick={() => onStop(s, true)}>Cancel all</button>
                    </>
                  )
                ) : (
                  <button type="button" className={s.older && !updating ? 'mff-btn mff-btn-primary mff-btn-small' : 'mff-btn mff-btn-small'} disabled={locked || busy || updating || !s.older} onClick={() => onRedo(s)}>
                    Redo templates
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// updating: the PDB files are being updated now.
function TemplateRedo({ api, updating, canRedo }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);
  const alive = useRef(true);

  const load = useCallback(() => {
    clearTimeout(timer.current);
    return api.get('/alphapulldown/feature-runs/templates')
      .then(res => {
        if (!alive.current) return;
        setData(res.data);
        setError('');
        clearTimeout(timer.current);
        if (res.data.sets.some(going)) timer.current = setTimeout(load, BUSY_MS);
      })
      // not every user of this tab may precompute: then the section stays away
      .catch(err => { if (alive.current && err.response?.status !== 403) setError(message(err)); });
  }, [api]);

  useEffect(() => {
    alive.current = true;
    load();
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
    };
  }, [load, updating]);

  function act(request) {
    setBusy(true);
    setError('');
    return request
      .then(load)
      .catch(err => setError(message(err)))
      .finally(() => setBusy(false));
  }

  function redo(set) {
    act(api.post(`/alphapulldown/feature-runs/${set.runId}/redo-templates`));
  }

  if (!data && !error) return null;
  return (
    <div>
      <div className="mff-box-head"><h4 className="mff-box-title">Redo templates <HelpIcon page="databases" anchor="redo-templates" label="Help on redoing templates" /></h4></div>
      {data && <p className="mff-muted">{`The PDB files here last changed on ${formatDateTime(data.pdbChangedAt)}. Features made before that used the older ones.`}</p>}
      {updating && <p className="mff-muted">Wait for the PDB update to end.</p>}
      {error && <div className="mff-error" role="alert">{error}</div>}
      {data && (data.sets.length === 0 ? <p className="mff-muted">No feature set has been precomputed yet.</p>
        : <Sets sets={data.sets} updating={updating} busy={busy} locked={canRedo === false} onRedo={redo} onStop={(s, all) => act(api.post(`/alphapulldown/feature-runs/${s.runId}/stop`, all ? { all: true } : undefined))} />)}
    </div>
  );
}

export default TemplateRedo;
