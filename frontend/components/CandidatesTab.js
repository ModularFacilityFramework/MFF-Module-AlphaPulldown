// Candidates tab: from the confirmed bait's genome (its proteome in the
// shared library) to a list of proteins to screen against the bait. It opens
// once the Bait (in code and storage "target") is confirmed. The filters are
// applied by the server; this page keeps what the user has set, per bait.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import styles from '../styles/TargetTab.module.css';
import shared from '../styles/SequencesTab.module.css';
import own from '../styles/CandidatesTab.module.css';
import CandidateFilters from './candidates/CandidateFilters';
import CandidateTable from './candidates/CandidateTable';
import SavedLists from './candidates/SavedLists';
import ProteinPicker from './candidates/ProteinPicker';
import OutsideProteins from './candidates/OutsideProteins';
import CollapsibleList, { candidatesText } from './CollapsibleList';
import Section, { stepText } from './candidates/Section';
import { usePageDraft, usePageState } from '../utils/pageState';
import { completeDefinition, saveFile, strandWord } from '../utils/candidates';
import { count, splitText, statusText } from '../utils/libraryFormat';
import { formatDate } from '../utils/dates';
import { HelpTip } from '../utils/help';

const OPEN_AT_FIRST = { bait: true, neighbourhood: true, operon: false, function: false, location: false, text: false, ids: false, hand: false, outside: false, saved: true, methods: false };
const POLL_MS = 3000;
const errorText = err => err.response?.data?.error || err.message;

function versionLabel(v) {
  return `${v.release.replace(/i$/, '')}${v.isoforms ? ' with isoforms' : ''}${v.subset === 'reviewed' ? ', reviewed only' : ''} — ${count(v.entries)} proteins`;
}

// What the annotation of the chosen proteome copy offers, in plain words.
function AnnotationStatus({ version, readOnly, onFetch }) {
  const a = version.annotation;
  if (a.state === 'running') return <div className="mff-warning">{`Fetching the genome annotation into the library (${a.phase}). This goes on if you leave the page.`}</div>;
  if (a.state === 'failed') {
    return (
      <div className="mff-error">
        {`The genome annotation could not be fetched: ${a.error}`}
        {!readOnly && <> <button type="button" className="mff-btn" onClick={() => onFetch(false)}>Try again</button></>}
      </div>
    );
  }
  if (a.state === 'none') {
    return <div className="mff-warning">The genome annotation of this proteome has not been fetched yet, so only pasted ids and hand picks work.{readOnly ? ' Someone who may change this project can fetch it by opening this tab.' : ''}</div>;
  }
  const noGenome = a.genome.status !== 'ok';
  const noUniprot = a.uniprot.status !== 'ok';
  return (
    <>
      <p className="mff-muted">
        {noGenome ? '' : `Gene positions: NCBI annotation of genome assembly ${a.assembly.id}. `}
        {noUniprot ? '' : `Annotation: UniProtKB release ${a.uniprot.release}. `}
        {`Fetched ${formatDate(a.fetchedAt)}.`} <HelpTip tab="baits" tipKey="annotation" anchor="annotation" />
      </p>
      {noUniprot && <div className="mff-warning" data-no-annotation><strong>This proteome has no annotation.</strong> {a.uniprot.reason} Only gene neighbourhood, same operon, pasted ids and hand picks work.</div>}
      {noGenome && <div className="mff-warning"><strong>Genes have no positions:</strong> {a.genome.reason} Gene neighbourhood and same operon do not work.</div>}
      {(noGenome || noUniprot) && !readOnly && <p><button type="button" className="mff-btn" onClick={() => onFetch(true)}>Look for the missing annotation again</button></p>}
    </>
  );
}

// Which proteins of the proteome stand for the bait; the user may choose
// others as the "bait gene" of the neighbourhood.
function BaitGenes({ api, base, info, definition, result, set, open, onToggle }) {
  const chosen = definition.anchors || [];
  const used = chosen.length && result ? result.anchors : info.anchors;
  const unplaced = !used.some(a => a.placed);
  return (
    <Section id="bait" title="The bait's genes" anchor="bait-genes" open={open} onToggle={onToggle}
      summary={used.filter(a => a.accession).map(a => a.gene || a.locusTag || a.accession).join(', ')}>
      <ul className={own.found}>
        {used.map(a => (
          <li key={`${a.chain}-${a.accession}`}>
            <span>
              {a.chain ? `Chain ${a.chain}: ` : ''}
              {a.accession ? `${[a.gene, a.locusTag, a.accession].filter(Boolean).join(' · ')} — ${a.name} (${statusText(a.reviewed)})` : 'no matching protein in this proteome'}
              <span className="mff-muted">
                {a.position ? ` on ${a.position.replicon}, strand ${strandWord(a.position.strand)}` : a.accession && info.hasGenome ? ' — not placed on the genome' : ''}
                {a.basis ? `; found by ${a.basis}` : ''}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {unplaced && info.hasGenome && <p className="mff-hint">None of them has a place on this genome. Choose the gene to measure from.</p>}
      <p className="mff-muted">Measure from another gene instead:</p>
      <ProteinPicker api={api} base={base} label="Find the gene" buttonText="Use as bait gene" chosen={chosen}
        onPick={accession => set({ anchors: [...chosen, accession] })} />
      {chosen.length > 0 && <button type="button" className="mff-btn" onClick={() => set({ anchors: null })}>Use the bait&apos;s own proteins again</button>}
    </Section>
  );
}

function Candidates({ coreApi, target, canEdit, onNavigate }) {
  const { api } = coreApi;
  const { Dialog } = coreApi.ui;
  const [saveOpen, setSaveOpen] = useState(false);
  const url = `/alphapulldown/targets/${target.id}`;
  const draft = usePageDraft(`candidates:${target.id}:draft`);
  const [work, setWork] = useState(() => {
    const kept = draft.restore(target.id) || {};
    return { proteomeId: kept.proteomeId || null, definition: completeDefinition(kept.definition), listId: kept.listId || null, name: kept.name || '', termQuery: kept.termQuery || '' };
  });
  const [open, setOpen] = usePageState('candidates:open', OPEN_AT_FIRST);
  const [context, setContext] = useState(null);
  const [info, setInfo] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const asked = useRef(0);
  const startedFor = useRef(new Set());

  const { definition } = work;
  const outsideList = definition.outside || [];
  useEffect(() => { draft.remember(target.id, work, false); }, [draft, target.id, work]);

  const set = useCallback(patch => setWork(w => ({ ...w, definition: { ...w.definition, ...patch } })), []);
  const change = useCallback((key, patch) => setWork(w => ({ ...w, definition: { ...w.definition, [key]: { ...w.definition[key], ...patch } } })), []);
  const toggle = id => setOpen(o => ({ ...OPEN_AT_FIRST, ...o, [id]: !({ ...OPEN_AT_FIRST, ...o })[id] }));
  const sections = { ...OPEN_AT_FIRST, ...open };
  const remove = useCallback(accession => setWork(w => ({
    ...w,
    definition: { ...w.definition, removed: [...w.definition.removed.filter(a => a !== accession), accession], added: w.definition.added.filter(a => a !== accession) }
  })), []);

  const loadContext = useCallback(() => api.get(`${url}/candidates`)
    .then(res => setContext(canEdit === false ? { ...res.data, readOnly: true } : res.data))
    .catch(err => setProblem(errorText(err))), [api, url, canEdit]);
  useEffect(() => { loadContext(); }, [loadContext]);

  const version = context ? context.versions.find(v => v.proteomeId === work.proteomeId) || context.versions[0] || null : null;
  const proteomeId = version ? version.proteomeId : null;
  const state = version ? version.annotation.state : null;
  const fetchedAt = version ? version.annotation.fetchedAt || '' : '';
  const base = `${url}/candidates/proteome/${proteomeId}`;

  const fetchAnnotation = useCallback(again => {
    setProblem('');
    return api.post(`${url}/candidates/annotation`, { proteomeId, again })
      .then(() => loadContext())
      .catch(err => setProblem(errorText(err)));
  }, [api, url, proteomeId, loadContext]);

  // The annotation is fetched the first time it is needed.
  useEffect(() => {
    if (state !== 'none' || context.readOnly || startedFor.current.has(proteomeId)) return;
    startedFor.current.add(proteomeId);
    fetchAnnotation(false);
  }, [state, proteomeId, context, fetchAnnotation]);

  useEffect(() => {
    if (state !== 'running') return undefined;
    const timer = window.setInterval(loadContext, POLL_MS);
    return () => window.clearInterval(timer);
  }, [state, loadContext]);

  useEffect(() => {
    setInfo(null);
    setResult(null);
    if (!proteomeId || state === 'running') return undefined;
    let live = true;
    api.get(base)
      .then(res => { if (live) setInfo(res.data); })
      .catch(err => { if (live) setProblem(errorText(err)); });
    return () => { live = false; };
  }, [api, base, proteomeId, state, fetchedAt]);

  // Apply the filters shortly after the last change.
  const definitionText = JSON.stringify(definition);
  useEffect(() => {
    if (!info) return undefined;
    asked.current += 1;
    const mine = asked.current;
    setBusy(true);
    const timer = window.setTimeout(() => {
      api.post(`${url}/candidates/evaluate`, { proteomeId, definition: JSON.parse(definitionText) })
        .then(res => {
          if (mine !== asked.current) return;
          setResult(res.data);
          setProblem('');
          setBusy(false);
        })
        .catch(err => {
          if (mine !== asked.current) return;
          setProblem(errorText(err));
          setBusy(false);
        });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [api, url, info, proteomeId, definitionText]);

  function openList(list) {
    setNotice('');
    setProblem('');
    api.get(`${url}/candidate-lists/${list.id}`)
      .then(res => {
        const held = context.versions.some(v => v.proteomeId === res.data.proteomeId);
        if (!held) setNotice('The proteome copy this list was made from is no longer in the library: its filters are applied to the current copy. Its CSV is still as saved.');
        setWork(w => ({ ...w, proteomeId: held ? res.data.proteomeId : w.proteomeId, definition: completeDefinition(res.data.result.definition), listId: res.data.id, name: res.data.name }));
      })
      .catch(err => setProblem(errorText(err)));
  }

  function save(asNew) {
    setSaving(true);
    setNotice('');
    setProblem('');
    const body = { name: work.name, proteomeId, definition };
    const request = !asNew && work.listId ? api.put(`${url}/candidate-lists/${work.listId}`, body) : api.post(`${url}/candidate-lists`, body);
    request
      .then(res => {
        setWork(w => ({ ...w, listId: res.data.id }));
        setNotice(`Saved "${work.name.trim()}".`);
        setSaveOpen(false);
        return loadContext();
      })
      .catch(err => setProblem(errorText(err)))
      .finally(() => setSaving(false));
  }

  function deleteList(list) {
    if (!window.confirm(`Delete the saved list "${list.name}"? Every bait of the project loses it. This cannot be undone.`)) return;
    api.delete(`${url}/candidate-lists/${list.id}`)
      .then(() => {
        if (work.listId === list.id) setWork(w => ({ ...w, listId: null }));
        return loadContext();
      })
      .catch(err => setProblem(errorText(err)));
  }

  function exportSaved(list, format) {
    setProblem('');
    api.get(`${url}/candidate-lists/${list.id}/export`, { params: { format } })
      .then(res => saveFile(res.data))
      .catch(err => setProblem(errorText(err)));
  }

  function exportCurrent(format) {
    setProblem('');
    api.post(`${url}/candidates/export`, { proteomeId, definition, format, name: work.name || target.name })
      .then(res => saveFile(res.data))
      .catch(err => setProblem(errorText(err)));
  }

  const header = (
    <>
      <h3 className="mff-box-title">{`Candidates for ${target.name}`}</h3>
      {problem && <div className="mff-error">{problem}</div>}
    </>
  );
  if (!context) return <div className="mff-box">{header}{!problem && <p className="mff-muted">Loading...</p>}</div>;
  if (!version) {
    return (
      <div className="mff-box">
        {header}
        <p className="mff-hint">
          {context.problem || `The candidates are picked from the bait's genome, ${context.genome.organism} (${context.genome.upid}), which is not in the shared library yet. Download it in the Library tab, then come back.`}
        </p>
        {onNavigate && <button type="button" className="mff-btn mff-btn-primary" onClick={() => onNavigate('library')}>Go to the Library tab</button>}
      </div>
    );
  }

  const opened = context.lists.find(l => l.id === work.listId) || null;
  const final = result ? result.steps.find(s => s.key === 'final') : null;
  const nameTaken = context.lists.some(l => l.name === work.name.trim() && l.id !== work.listId);

  return (
    <div className="mff-box">
      {header}
      {notice && <div className="mff-ok"><span>{notice}</span><button type="button" className={shared.bannerClose} aria-label="Close" onClick={() => setNotice('')}>×</button></div>}
      <p className="mff-hint">
        {`Starting proteome: ${version.organism} (${context.genome.upid}): ${count(version.entries)} proteins${version.reviewed === null ? '' : `: ${splitText(version.reviewed, version.unreviewed)}`}. `}
        <HelpTip tab="baits" tipKey="starting_proteome" anchor="what-you-see" />
      </p>
      <div className="mff-toolbar">
        <label htmlFor="candidates-copy">Library copy</label>
        <select id="candidates-copy" className="mff-input" value={proteomeId} onChange={e => setWork(w => ({ ...w, proteomeId: Number(e.target.value) }))}>
          {context.versions.map(v => <option key={v.proteomeId} value={v.proteomeId}>{versionLabel(v)}</option>)}
        </select>
      </div>
      <AnnotationStatus version={version} readOnly={context.readOnly} onFetch={fetchAnnotation} />
      {!info && state !== 'running' && !problem && <p className="mff-muted">Reading the proteome...</p>}

      {info && (
        <>
          <BaitGenes api={api} base={base} info={info} definition={definition} result={result} set={set} open={sections.bait} onToggle={() => toggle('bait')} />
          <div className="mff-box-head"><h4 className="mff-box-title">Filters <HelpTip tab="baits" tipKey="filters" anchor="filters" /></h4></div>
          <CandidateFilters
            api={api} base={base} definition={definition} change={change} set={set} info={info} result={result}
            locationChoices={context.locationChoices} open={sections} onToggle={toggle}
            termQuery={work.termQuery} onTermQuery={termQuery => setWork(w => ({ ...w, termQuery }))} onProblem={setProblem}
          />
          <Section id="outside" title="Proteins from outside the genome" anchor="outside" open={sections.outside} onToggle={() => toggle('outside')}
            summary={outsideList.length > 0 ? `${count(outsideList.length)} added` : ''}>
            <OutsideProteins api={api} stateKey={`candidates:${target.id}`} list={outsideList} onChange={outside => set({ outside })} readOnly={context.readOnly} />
          </Section>
          <button type="button" className="mff-btn" onClick={() => setWork(w => ({ ...w, definition: completeDefinition(null), listId: null, name: '', termQuery: '' }))}>Clear all filters</button>
        </>
      )}

      {result && (
        <>
          <div className="mff-box-head"><h4 className="mff-box-title">Candidate list {busy ? <span className="mff-muted">updating...</span> : null}</h4></div>
          {result.warnings.map(w => <div key={w} className="mff-warning">{w}</div>)}
          <ol className={own.steps} data-steps>
            {result.steps.map(s => <li key={s.key} data-step={s.key}><strong>{s.label}:</strong> {stepText(s)}</li>)}
          </ol>
          {definition.removed.length > 0 && (
            <p className="mff-muted">
              {`Removed by hand: ${definition.removed.length}. `}
              <button type="button" className="mff-btn" onClick={() => set({ removed: [] })}>Put them back</button>
            </p>
          )}
          {result.rows.length === 0 ? (
            <div className="mff-empty">No candidate yet: switch on a filter, paste ids or add proteins by hand.</div>
          ) : (
            <>
              {result.total > result.rows.length && <div className="mff-warning">{`${count(result.total)} proteins: only the first ${count(result.rows.length)} are shown. Narrow the list before saving it.`}</div>}
              <CollapsibleList stateKey={`candidates:${target.id}`} summary={candidatesText(result.total)}>
                <CandidateTable rows={result.rows} readOnly={context.readOnly} onRemove={remove} />
              </CollapsibleList>
              <div className="mff-toolbar">
                <button type="button" className="mff-btn" onClick={() => exportCurrent('csv')}>Export CSV</button>
                <button type="button" className="mff-btn" onClick={() => exportCurrent('fasta')}>Export FASTA</button>
              </div>
            </>
          )}
          {opened && final && opened.entries !== final.count + outsideList.length && (
            <p className="mff-muted">{`"${opened.name}" was saved with ${count(opened.entries)} proteins; the filters now give ${count(final.count + outsideList.length)}.`}</p>
          )}
          {!context.readOnly && (
            <div className="mff-toolbar">
              <button type="button" className="mff-btn mff-btn-primary" disabled={busy || !final || !(final.count + outsideList.length)} onClick={() => { setProblem(''); setSaveOpen(true); }}>
                {opened ? 'Save this list...' : 'Save list...'}
              </button>
              <HelpTip tab="baits" tipKey="save" anchor="save" />
            </div>
          )}
          {!context.readOnly && saveOpen && (
            <Dialog
              title={opened ? 'Save the list' : 'Save the list of candidates'}
              onClose={() => setSaveOpen(false)}
              width={640}
              actions={(
                <>
                  <button type="button" className="mff-btn" onClick={() => setSaveOpen(false)}>Cancel</button>
                  {opened && <button type="button" className="mff-btn mff-btn-primary" disabled={saving || busy || !work.name.trim() || nameTaken || !final || !(final.count + outsideList.length)} onClick={() => save(false)}>Update saved list</button>}
                  <button type="button" className={opened ? 'mff-btn' : 'mff-btn mff-btn-primary'} disabled={saving || busy || !work.name.trim() || context.lists.some(l => l.name === work.name.trim()) || !final || !(final.count + outsideList.length)} onClick={() => save(true)}>
                {opened ? 'Save as a new list' : 'Save list'}
              </button>
                </>
              )}
            >
              {problem && <p className="mff-danger-text" role="alert">{problem}</p>}
              <input className={`mff-input ${shared.inputWide}`} aria-label="Name of the list" placeholder="Name this list" maxLength={100} value={work.name} onChange={e => setWork(w => ({ ...w, name: e.target.value }))} />
              {nameTaken && <p className="mff-hint">A list of this project already has that name.</p>}
            </Dialog>
          )}
          <Section id="methods" title="Methods text" anchor="save" open={sections.methods} onToggle={() => toggle('methods')}>
            <div className={own.methods} data-methods>{result.methods}</div>
            <button type="button" className="mff-btn" onClick={() => navigator.clipboard.writeText(result.methods).then(() => setNotice('Methods text copied.'), () => setProblem('The browser did not allow copying: select the text instead.'))}>Copy</button>
          </Section>
        </>
      )}

      <div className="mff-box-head"><h4 className="mff-box-title">Saved lists of this project</h4></div>
      <SavedLists lists={context.lists} baitId={target.id} openId={work.listId} readOnly={context.readOnly} busy={saving} onOpen={openList} onExport={exportSaved} onDelete={deleteList} />
    </div>
  );
}

function CandidatesTab({ coreApi, target, canEdit, onNavigate }) {
  if (!target || target.status !== 'confirmed') {
    return (
      <div className={styles.locked}>
        <p>Confirm the bait first. The candidates are picked from the bait&apos;s genome, so this tab opens once the bait is confirmed.</p>
        {onNavigate && <button type="button" className="mff-btn mff-btn-primary" onClick={() => onNavigate('target')}>Go to the Bait tab</button>}
      </div>
    );
  }
  return <Candidates key={target.id} coreApi={coreApi} target={target} canEdit={canEdit} onNavigate={onNavigate} />;
}

export default CandidatesTab;
