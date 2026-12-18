// The folds of a screen that go on to ABCFold: a rule (the scores a fold must
// reach, how many to keep) plus changes by hand. Every change is saved with
// the screen at once, so the choice is there when the user comes back.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HelpIcon, HelpTip } from '../../utils/help';
import { count } from '../../utils/libraryFormat';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { SearchBox, useSearchedRows } from '../../utils/searchBox';
import { formatScore } from '../../utils/screenPatterns';

const message = err => err.response?.data?.error || err.message;
const SAVE_DELAY_MS = 600;
const FIELDS = [
  { key: 'minIptm', tipKey: 'least_iptm', label: 'Least ipTM', tip: 'Whole-complex ipTM of the fold. Empty: no limit.' },
  { key: 'minIpsae', tipKey: 'least_ipsae', label: 'Least ipSAE', tip: 'ipSAE from AlphaJudge. Empty: no limit.' },
  { key: 'minPdockq2', tipKey: 'least_pdockq2', label: 'Least pDockQ2', tip: 'pDockQ2 from AlphaJudge. Empty: no limit.' },
  { key: 'maxInterfacePae', tipKey: 'most_interface_pae', label: 'Most interface PAE', tip: 'Smallest error between bait and candidate, in angstrom. Empty: no limit.' },
  { key: 'top', tipKey: 'keep_best', label: 'Keep the best', tip: 'How many folds go on, best first.' }
];

const toText = v => (v === null || v === undefined ? '' : String(v));
const toValue = text => (text.trim() === '' ? null : Number(text));

function Shortlist({ coreApi, screen, canEdit, onChanged }) {
  const locked = canEdit === false || (screen && screen.canChange === false);
  const { api } = coreApi;
  const [data, setData] = useState(null);
  const [fields, setFields] = useState({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [folds, setFolds] = useState([]);
  const timer = useRef(null);

  const adopt = useCallback(res => {
    setData(res);
    setFields(Object.fromEntries(FIELDS.map(f => [f.key, toText(res.rule[f.key])])));
  }, []);

  useEffect(() => {
    let alive = true;
    setData(null);
    Promise.all([api.get(`/alphapulldown/screens/${screen.id}/shortlist`), api.get(`/alphapulldown/screens/${screen.id}/folds`)])
      .then(([short, list]) => {
        if (!alive) return;
        adopt(short.data);
        setFolds(list.data.folds);
        setError('');
      })
      .catch(err => { if (alive) setError(message(err)); });
    return () => { alive = false; };
  }, [api, screen.id, adopt]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const save = useCallback((rule, added, removed) => {
    setSaving(true);
    return api.put(`/alphapulldown/screens/${screen.id}/shortlist`, { rule, added, removed })
      .then(res => {
        setData(prev => ({ ...prev, ...res.data, saved: true }));
        setError('');
        if (onChanged) onChanged();
        // the ranking does not depend on the rule's numbers except pass/fail: ask again
        return api.get(`/alphapulldown/screens/${screen.id}/shortlist`).then(r => setData(r.data));
      })
      .catch(err => setError(message(err)))
      .finally(() => setSaving(false));
  }, [api, screen.id, onChanged]);

  const ruleOf = (nextFields, onePerCandidate) => ({
    ...Object.fromEntries(FIELDS.map(f => [f.key, toValue(nextFields[f.key] === undefined ? '' : nextFields[f.key])])),
    onePerCandidate
  });
  const change = (key, text) => {
    const next = { ...fields, [key]: text };
    setFields(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => save(ruleOf(next, data.rule.onePerCandidate), data.added, data.removed), SAVE_DELAY_MS);
  };
  const toggleMember = ord => {
    const member = data.members.includes(ord);
    let { added, removed } = data;
    if (member) {
      if (added.includes(ord)) added = added.filter(o => o !== ord);
      else removed = [...removed, ord];
    } else if (removed.includes(ord)) removed = removed.filter(o => o !== ord);
    else added = [...added, ord];
    setData(prev => ({ ...prev, added, removed }));
    save(data.rule, added, removed);
  };

  const byOrd = useMemo(() => new Map(folds.map(f => [f.ord, f])), [folds]);
  const rows = useMemo(() => (data ? data.ranking.map(r => ({ ...r, fold: byOrd.get(r.ord) || {}, member: data.members.includes(r.ord) })) : []), [data, byOrd]);
  const search = useSearchedRows(rows, { rememberAs: 'alphapulldown.modelling.shortlist' });
  const table = useSortedRows(search.rows, {
    member: { value: r => (r.member ? 1 : 0), type: 'number' },
    rank: { value: r => r.rank, type: 'number' },
    candidate: { value: r => r.candidate || '', type: 'text' },
    description: { value: r => r.fold.candidateDescription || '', type: 'text' },
    pattern: { value: r => r.fold.pattern || '', type: 'text' },
    composite: { value: r => r.composite, type: 'number' },
    interfaceIptm: { value: r => r.criteria.interfaceIptm, type: 'number' },
    ipsae: { value: r => r.criteria.ipsae, type: 'number' },
    pdockq2: { value: r => r.criteria.pdockq2, type: 'number' },
    pae: { value: r => r.criteria.pae, type: 'number' },
    iptm: { value: r => r.criteria.iptm, type: 'number' }
  }, { rememberAs: 'alphapulldown.modelling.shortlist' });

  if (error && !data) return <p className="mff-danger-text">{error}</p>;
  if (!data) return <p className="mff-muted">Reading the shortlist…</p>;
  return (
    <div>
      <div className="mff-box-head"><h4 className="mff-box-title">Shortlist <HelpIcon page="modelling" anchor="shortlist" label="Help on the shortlist" /></h4></div>
      <p className="mff-hint">
        The folds that pass the limits are ranked by how they stand among all the folds of the screen on the interface scores
        (interface ipTM, ipSAE, pDockQ2 and interface PAE, each by rank, then averaged), so no single score decides. The best go on. You can add or remove any fold by hand.
      </p>
      <div className="mff-toolbar">
        {FIELDS.map(f => (
          <label key={f.key}><HelpTip tab="modelling" tipKey={f.tipKey}>{f.label}</HelpTip>{' '}
            <input className="mff-input" style={{ width: '5em' }} inputMode="decimal" value={fields[f.key] === undefined ? '' : fields[f.key]} disabled={locked} onChange={e => change(f.key, e.target.value)} aria-label={f.label} />
          </label>
        ))}
        <label className="mff-check">
          <input type="checkbox" checked={data.rule.onePerCandidate} disabled={locked} onChange={e => save(ruleOf(fields, e.target.checked), data.added, data.removed)} />
          <HelpTip tab="modelling" tipKey="one_per_candidate"><span>One fold per candidate</span></HelpTip>
        </label>
        {saving && <span className="mff-muted">Saving…</span>}
      </div>
      {error && <p className="mff-danger-text" role="alert">{error}</p>}
      <p><strong>{`${count(data.members.length)} fold${data.members.length === 1 ? '' : 's'} on the shortlist`}</strong>{` of ${count(rows.length)} finished.`}</p>
      {rows.length === 0 ? <p className="mff-muted">No fold has finished yet.</p> : (
        <>
        <SearchBox search={search} placeholder="Search the folds" />
        <div className="mff-table-wrap">
          <table className="mff-table">
            <thead>
              <tr>
                <SortHeader table={table} column="member">On the list</SortHeader>
                <SortHeader table={table} column="rank" className="mff-num">Rank</SortHeader>
                <SortHeader table={table} column="candidate">Candidate</SortHeader>
                <SortHeader table={table} column="description">Protein</SortHeader>
                <SortHeader table={table} column="pattern">Fold</SortHeader>
                <SortHeader table={table} column="composite" className="mff-num">Combined</SortHeader>
                <SortHeader table={table} column="interfaceIptm" className="mff-num">Interface ipTM</SortHeader>
                <SortHeader table={table} column="ipsae" className="mff-num">ipSAE</SortHeader>
                <SortHeader table={table} column="pdockq2" className="mff-num">pDockQ2</SortHeader>
                <SortHeader table={table} column="pae" className="mff-num">Interface PAE min</SortHeader>
                <SortHeader table={table} column="iptm" className="mff-num">ipTM</SortHeader>
                <th>Why not</th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(r => (
                <tr key={r.ord}>
                  <td><input type="checkbox" checked={r.member} disabled={locked} onChange={() => toggleMember(r.ord)} aria-label={`Fold of ${r.candidate} on the shortlist`} /></td>
                  <td className="mff-num">{r.rank === null ? '' : r.rank}</td>
                  <td className="mff-mono">{r.candidate}</td>
                  <td>{r.fold.candidateDescription}</td>
                  <td title={r.fold.spec}>{r.fold.pattern}</td>
                  <td className="mff-num">{formatScore(r.composite)}</td>
                  <td className="mff-num">{formatScore(r.criteria.interfaceIptm)}</td>
                  <td className="mff-num">{formatScore(r.criteria.ipsae)}</td>
                  <td className="mff-num">{formatScore(r.criteria.pdockq2)}</td>
                  <td className="mff-num">{formatScore(r.criteria.pae, 1)}</td>
                  <td className="mff-num">{formatScore(r.criteria.iptm)}</td>
                  <td>{r.passes ? '' : r.why.join('; ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}

export default Shortlist;
