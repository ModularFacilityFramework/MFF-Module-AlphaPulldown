// The Summary step: the finished folds of a screen side by side, the screen's
// scores and what each modelling engine said, ranked and filterable. Reads what
// is stored (the Modelling tab brings the engines' numbers up to date).
import React, { useEffect, useMemo, useState } from 'react';
import styles from '../styles/SequencesTab.module.css';
import { usePageState } from '../utils/pageState';
import { HelpIcon, HelpTip } from '../utils/help';
import { formatDateTime } from '../utils/dates';
import { count } from '../utils/libraryFormat';
import { SortHeader, useSortedRows } from '../utils/sortableTable';
import CollapsibleList, { candidatesText } from './CollapsibleList';
import SummaryGraphs, { bestOf } from './screen/SummaryGraphs';
import BestModels from './screen/BestModels';
import ScreenMethods from './screen/ScreenMethods';
import { SendTicked, useTicked } from './screen/SendToAbcfold';
import OpenInMoorhen from './OpenInMoorhen';
import { fetchFoldModels } from '../utils/foldModels';
import { formatScore } from '../utils/screenPatterns';
import { FLAG_TEXT, engineLabel } from '../utils/modelling';

const message = err => err.response?.data?.error || err.message;
const num = text => (String(text).trim() === '' || !Number.isFinite(Number(text)) ? null : Number(text));

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function csvOf(engines, rows) {
  const cell = v => {
    const text = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const head = ['candidate', 'description', 'fold', 'residues', 'combined_percentile', 'rank', 'on_shortlist', 'interface_ipTM', 'ipSAE', 'pDockQ2', 'interface_PAE_min', 'ipTM', 'engines_passing', 'engines_run', 'flags'];
  engines.forEach(e => head.push(`${e}_ipTM`, `${e}_interface_ipTM`, `${e}_ranking_score`));
  const lines = rows.map(r => {
    const cells = [r.candidate, r.description, r.pattern, r.residues, r.composite, r.rank, r.onShortlist ? 'yes' : 'no', r.criteria.interfaceIptm, r.criteria.ipsae, r.criteria.pdockq2, r.criteria.pae, r.iptm, r.enginesPassing, r.enginesRun, r.flags.map(f => FLAG_TEXT[f] || f).join('; ')];
    engines.forEach(e => { const s = r.engines[e]; cells.push(s ? s.iptm : '', s ? s.interfaceIptm : '', s ? s.rankingScore : ''); });
    return cells.map(cell).join(',');
  });
  return `${[head.join(','), ...lines].join('\n')}\n`;
}

function Detail({ data, row }) {
  // the folds of the candidate and the same-size controls, as one list to sort
  const rows = [
    ...data.rows.filter(r => r.candidate === row.candidate).map(r => ({
      key: `f${r.ord}`, spec: r.spec, label: r.pattern, residues: r.residues, criteria: r.criteria, iptm: r.iptm,
      engines: r.enginesRun > 0 ? `${r.enginesPassing} of ${r.enginesRun} pass` : '', passing: r.enginesRun > 0 ? r.enginesPassing : null
    })),
    ...data.controls.map(c => ({
      key: `c${c.ord}`, spec: c.spec, label: `${c.control} only, ${c.pattern}`, residues: c.residues, criteria: c.criteria || null, iptm: c.iptm,
      engines: 'Control', passing: null
    }))
  ];
  const score = pick => r => (r.criteria ? pick(r.criteria) : null);
  const table = useSortedRows(rows, {
    fold: { value: r => r.label, type: 'text' },
    residues: { value: r => r.residues, type: 'number' },
    interface: { value: score(c => c.interfaceIptm), type: 'number' },
    ipsae: { value: score(c => c.ipsae), type: 'number' },
    pdockq2: { value: score(c => c.pdockq2), type: 'number' },
    pae: { value: score(c => c.pae), type: 'number' },
    iptm: { value: r => r.iptm, type: 'number' },
    engines: { value: r => r.passing, type: 'number' }
  }, { rememberAs: 'alphapulldown.summary.detail' });
  const shown = (r, key, digits) => (r.criteria ? formatScore(r.criteria[key], digits) : '');
  return (
    <div className={styles.panel}>
      <h4 className={styles.sectionTitle}>{`${row.candidate}${row.description ? ` · ${row.description}` : ''}`}</h4>
      <p className={styles.hint}>All the folds of this candidate in the screen, with the same-size controls below. Folds of different size are compared on the interface scores, not on the whole-complex ipTM.</p>
      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead>
            <tr>
              <SortHeader table={table} column="fold">Fold</SortHeader>
              <SortHeader table={table} column="residues" className={styles.numeric}>Residues</SortHeader>
              <SortHeader table={table} column="interface" className={styles.numeric}>Interface ipTM</SortHeader>
              <SortHeader table={table} column="ipsae" className={styles.numeric}>ipSAE</SortHeader>
              <SortHeader table={table} column="pdockq2" className={styles.numeric}>pDockQ2</SortHeader>
              <SortHeader table={table} column="pae" className={styles.numeric}>Interface PAE min</SortHeader>
              <SortHeader table={table} column="iptm" className={styles.numeric}>ipTM</SortHeader>
              <SortHeader table={table} column="engines">Engines</SortHeader>
            </tr>
          </thead>
          <tbody>
            {table.rows.map(r => (
              <tr key={r.key}>
                <td title={r.spec}>{r.label}</td>
                <td className={styles.numeric}>{count(r.residues)}</td>
                <td className={styles.numeric}>{shown(r, 'interfaceIptm')}</td>
                <td className={styles.numeric}>{shown(r, 'ipsae')}</td>
                <td className={styles.numeric}>{shown(r, 'pdockq2')}</td>
                <td className={styles.numeric}>{shown(r, 'pae', 1)}</td>
                <td className={styles.numeric}>{formatScore(r.iptm)}</td>
                <td>{r.engines}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// A part of the page that can be folded, kept per user.
function Part({ name, sid, title, help, children }) {
  const [open, setOpen] = usePageState(`summary:part:${name}:${sid}`, true, v => typeof v === 'boolean');
  return (
    <div>
      <h4 className={styles.sectionTitle}>
        <button type="button" className={styles.btnGray} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
        {' '}{title} {help}
      </h4>
      {open && children}
    </div>
  );
}

function Summary({ coreApi, screen, canSend }) {
  const { api } = coreApi;
  const sid = screen.id;
  const { ticked, toggle, clear } = useTicked(sid);
  const [sentCount, setSentCount] = useState(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [search, setSearch] = usePageState(`summary:search:${sid}`, '', v => typeof v === 'string');
  const [minIface, setMinIface] = usePageState(`summary:min-interface:${sid}`, '', v => typeof v === 'string');
  const [minIpsae, setMinIpsae] = usePageState(`summary:min-ipsae:${sid}`, '', v => typeof v === 'string');
  const [minPdock, setMinPdock] = usePageState(`summary:min-pdockq2:${sid}`, '', v => typeof v === 'string');
  const [minEngines, setMinEngines] = usePageState(`summary:min-engines:${sid}`, '', v => typeof v === 'string');
  const [onlyModelled, setOnlyModelled] = usePageState(`summary:only-modelled:${sid}`, false, v => typeof v === 'boolean');
  const [onlyShortlist, setOnlyShortlist] = usePageState(`summary:only-shortlist:${sid}`, false, v => typeof v === 'boolean');
  const [hideFlagged, setHideFlagged] = usePageState(`summary:hide-flagged:${sid}`, false, v => typeof v === 'boolean');
  const [openOrd, setOpenOrd] = usePageState(`summary:open:${sid}`, null, v => v === null || Number.isInteger(v));

  useEffect(() => {
    let alive = true;
    api.get(`/alphapulldown/screens/${sid}/summary`)
      .then(res => { if (alive) { setData(res.data); setError(''); } })
      .catch(err => { if (alive) setError(message(err)); });
    return () => { alive = false; };
  }, [api, sid]);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = search.trim().toLowerCase();
    const iface = num(minIface);
    const ipsae = num(minIpsae);
    const pdock = num(minPdock);
    const engines = num(minEngines);
    const atLeast = (value, min) => min === null || (value !== null && value >= min);
    return data.rows.filter(r => (!needle || `${r.candidate} ${r.description}`.toLowerCase().includes(needle))
      && atLeast(r.criteria.interfaceIptm, iface) && atLeast(r.criteria.ipsae, ipsae) && atLeast(r.criteria.pdockq2, pdock)
      && (engines === null || r.enginesPassing >= engines)
      && (!onlyModelled || r.modelled) && (!onlyShortlist || r.onShortlist)
      && !(hideFlagged && r.flags.some(f => f !== 'not_modelled')));
  }, [data, search, minIface, minIpsae, minPdock, minEngines, onlyModelled, onlyShortlist, hideFlagged]);

  const columns = useMemo(() => {
    const out = {
      composite: { value: r => r.composite, type: 'number' },
      candidate: { value: r => r.candidate || '', type: 'text' },
      description: { value: r => r.description, type: 'text' },
      pattern: { value: r => r.pattern, type: 'text' },
      interface: { value: r => r.criteria.interfaceIptm, type: 'number' },
      ipsae: { value: r => r.criteria.ipsae, type: 'number' },
      pdockq2: { value: r => r.criteria.pdockq2, type: 'number' },
      pae: { value: r => r.criteria.pae, type: 'number' },
      agree: { value: r => (r.enginesRun > 0 ? r.enginesPassing / r.enginesRun : null), type: 'number' },
      flags: { value: r => r.flags.length, type: 'number' }
    };
    (data ? data.engines : []).forEach(e => {
      out[`${e}:iptm`] = { value: r => (r.engines[e] ? r.engines[e].iptm : null), type: 'number' };
      out[`${e}:interface`] = { value: r => (r.engines[e] ? r.engines[e].interfaceIptm : null), type: 'number' };
    });
    return out;
  }, [data]);
  const table = useSortedRows(rows, columns, { rememberAs: 'alphapulldown.summary' });

  if (error && !data) return <p className={styles.errorText}>{error}</p>;
  if (!data) return <p className={styles.muted}>Reading the summary…</p>;
  if (data.rows.length === 0) return <p className={styles.muted}>No fold of this screen has finished yet.</p>;
  const open = data.rows.find(r => r.ord === openOrd) || null;
  const field = (label, tipKey, value, set, width = '5em') => (
    <label><HelpTip tab="summary" tipKey={tipKey}>{label}</HelpTip>{' '}
      <input className={styles.input} style={{ width }} inputMode="decimal" value={value} onChange={e => set(e.target.value)} aria-label={label} />
    </label>
  );
  const best = bestOf(data.rows);
  const tickedRows = ticked.filter(ord => data.rows.some(r => r.ord === ord));
  return (
    <div>
      <Part name="graphs" sid={sid} title="Graphs of the scores" help={<HelpIcon page="summary" anchor="graphs" label="Help on the graphs" />}>
        <SummaryGraphs rows={data.rows} />
      </Part>
      <Part name="models" sid={sid} title={`The ${best.length} best folds in 3D`} help={null}>
        <BestModels coreApi={coreApi} screen={screen} best={best} />
      </Part>
      <Part name="methods" sid={sid} title="Materials and methods" help={null}>
        <ScreenMethods api={api} screenId={sid} refreshKey={sentCount} />
      </Part>
      <p className={styles.hint}>
        {`${count(data.counts.done)} finished folds, ${count(data.counts.modelled)} modelled, ${count(data.counts.onShortlist)} on the shortlist`}
        {data.counts.notDone > 0 ? `; ${count(data.counts.notDone)} not finished` : ''}.
        {' '}The combined value is the average of the fold&apos;s place among all folds on interface ipTM, ipSAE, pDockQ2 and interface PAE (1 is the best of them). An engine passes a fold when its ipTM is at least {data.cutoff}, the least ipTM of the shortlist rule.
      </p>
      {data.agreement.length > 0 && (
        <p className={styles.hint}>
          {data.agreement.map(a => (a.rho === null ? `${engineLabel(a.engine)}: too few folds to compare` : `${engineLabel(a.engine)} follows the screen's interface ipTM with rank correlation ${a.rho.toFixed(2)} over ${count(a.n)} folds`)).join('. ')}.
        </p>
      )}
      <CollapsibleList stateKey={`summary:${sid}`} summary={candidatesText(new Set(data.rows.filter(r => r.candidate).map(r => r.candidate)).size, `, ${count(data.rows.length)} folds`)}>
      <div className={styles.controls}>
        <label>Search <input className={styles.input} type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Accession or name" /></label>
        {field('Least interface ipTM', 'min_interface_iptm', minIface, setMinIface)}
        {field('Least ipSAE', 'min_ipsae', minIpsae, setMinIpsae)}
        {field('Least pDockQ2', 'min_pdockq2', minPdock, setMinPdock)}
        {data.engines.length > 0 && field('Engines passing at least', 'min_engines', minEngines, setMinEngines, '3em')}
        <label className={styles.checkboxField}><input type="checkbox" checked={onlyModelled} onChange={e => setOnlyModelled(e.target.checked)} /><HelpTip tab="summary" tipKey="only_modelled"><span>Modelled only</span></HelpTip></label>
        <label className={styles.checkboxField}><input type="checkbox" checked={onlyShortlist} onChange={e => setOnlyShortlist(e.target.checked)} /><span>Shortlist only</span></label>
        <label className={styles.checkboxField}><input type="checkbox" checked={hideFlagged} onChange={e => setHideFlagged(e.target.checked)} /><HelpTip tab="summary" tipKey="hide_flagged"><span>Hide flagged</span></HelpTip></label>
        <button type="button" className={styles.btnGray} onClick={() => download(`${data.screen.name.replace(/[^A-Za-z0-9_.-]+/g, '_')}_summary.csv`, csvOf(data.engines, table.rows))}>Download as CSV</button>
        <SendTicked api={api} screen={screen} ticked={tickedRows} canSend={canSend} onSent={() => { clear(); setSentCount(n => n + 1); }} />
        <OpenInMoorhen coreApi={coreApi} projectId={screen.scienceProjectId} disabled={tickedRows.length === 0} label="Open the ticked in Moorhen" getFiles={() => fetchFoldModels(api, screen, data.rows.filter(r => tickedRows.includes(r.ord)))} />
      </div>
      <p className={styles.hint}>{`${count(table.rows.length)} of ${count(data.rows.length)} folds shown. Click a row for all the folds of that candidate.`}</p>
      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Send</th>
              <SortHeader table={table} column="composite" className={styles.numeric}>Combined</SortHeader>
              <SortHeader table={table} column="candidate">Candidate</SortHeader>
              <SortHeader table={table} column="description">Protein</SortHeader>
              <SortHeader table={table} column="pattern">Fold</SortHeader>
              <SortHeader table={table} column="interface" className={styles.numeric}>Interface ipTM</SortHeader>
              <SortHeader table={table} column="ipsae" className={styles.numeric}>ipSAE</SortHeader>
              <SortHeader table={table} column="pdockq2" className={styles.numeric}>pDockQ2</SortHeader>
              <SortHeader table={table} column="pae" className={styles.numeric}>Interface PAE min</SortHeader>
              {data.engines.map(e => (
                <React.Fragment key={e}>
                  <SortHeader table={table} column={`${e}:interface`} className={styles.numeric}>{`${engineLabel(e)} interface ipTM`}</SortHeader>
                  <SortHeader table={table} column={`${e}:iptm`} className={styles.numeric}>{`${engineLabel(e)} ipTM`}</SortHeader>
                </React.Fragment>
              ))}
              <SortHeader table={table} column="agree" className={styles.numeric}>Engines passing</SortHeader>
              <SortHeader table={table} column="flags">Flags</SortHeader>
            </tr>
          </thead>
          <tbody>
            {table.rows.map(r => (
              <tr key={r.ord} onClick={() => setOpenOrd(openOrd === r.ord ? null : r.ord)} style={{ cursor: 'pointer', fontWeight: r.onShortlist ? 600 : undefined }} aria-selected={openOrd === r.ord}>
                <td onClick={e => e.stopPropagation()}><input type="checkbox" checked={ticked.includes(r.ord)} onChange={() => toggle(r.ord)} aria-label={`Send ${r.candidate || `fold ${r.ord}`} to ABCFold`} /></td>
                <td className={styles.numeric}>{formatScore(r.composite)}</td>
                <td className={styles.mono}>{r.candidate}</td>
                <td>{r.description}</td>
                <td title={r.spec}>{r.pattern}</td>
                <td className={styles.numeric}>{formatScore(r.criteria.interfaceIptm)}</td>
                <td className={styles.numeric}>{formatScore(r.criteria.ipsae)}</td>
                <td className={styles.numeric}>{formatScore(r.criteria.pdockq2)}</td>
                <td className={styles.numeric}>{formatScore(r.criteria.pae, 1)}</td>
                {data.engines.map(e => (
                  <React.Fragment key={e}>
                    <td className={styles.numeric}>{r.engines[e] ? formatScore(r.engines[e].interfaceIptm) : ''}</td>
                    <td className={styles.numeric}>{r.engines[e] ? formatScore(r.engines[e].iptm) : ''}</td>
                  </React.Fragment>
                ))}
                <td className={styles.numeric}>{r.enginesRun > 0 ? `${r.enginesPassing} of ${r.enginesRun}` : ''}</td>
                <td>{r.flags.map(f => FLAG_TEXT[f] || f).join('; ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </CollapsibleList>
      {open && <Detail data={data} row={open} />}
    </div>
  );
}

function SummaryTab({ coreApi, target, onNavigate, canEdit }) {
  const { api } = coreApi;
  const targetId = target ? target.id : null;
  const [screens, setScreens] = useState(null);
  const [error, setError] = useState('');
  const [screenId, setScreenId] = usePageState(`summary:screen:${targetId}`, null, v => v === null || Number.isInteger(v));

  useEffect(() => {
    if (!targetId) return undefined;
    let alive = true;
    api.get(`/alphapulldown/targets/${targetId}/screens`)
      .then(res => { if (alive) { setScreens(res.data.screens); setError(''); } })
      .catch(err => { if (alive) setError(message(err)); });
    return () => { alive = false; };
  }, [api, targetId]);

  if (!target || target.status !== 'confirmed') return <div className={styles.panel}><p>Confirm the bait first.</p></div>;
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
      <h4 className={styles.sectionTitle}>Summary of the screen <HelpIcon page="summary" label="Help on the summary" /></h4>
      <label className={styles.controls}>
        <span>Screen</span>
        <select className={styles.select} value={chosen.id} onChange={e => setScreenId(Number(e.target.value))} aria-label="Screen to summarise">
          {usable.map(s => <option key={s.id} value={s.id}>{`${s.name} · ${formatDateTime(s.createdAt)}`}</option>)}
        </select>
      </label>
      <Summary key={chosen.id} coreApi={coreApi} screen={chosen} canSend={canEdit !== false && chosen.canChange !== false} />
    </div>
  );
}

export default SummaryTab;
