// The Bait tab for one bait of a project (code name: target): define the bait (one chain or many), its
// genome (taken from the first UniProt chain's entry, or chosen by hand; the
// chains are checked against it at once), optionally attach a 3D model, and confirm.
// Everything is saved as a draft whether or not it is validated; the Candidates
// tab opens only once the bait is confirmed. The owner edits; a developer
// or administrator opening someone else's target gets it read-only (the
// server decides - this component only follows `readOnly`).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import TargetChain from './TargetChain';
import TargetGenome from './TargetGenome';
import GenomeStatus from './GenomeStatus';
import useGenomeFromChains from './useGenomeFromChains';
import TargetModel from './TargetModel';
import { usePageDraft, usePageState } from '../utils/pageState';
import { formatDateTime } from '../utils/dates';
import shared from '../styles/SequencesTab.module.css';
import styles from '../styles/TargetTab.module.css';
import { HelpIcon, HelpTip } from '../utils/help';
import { READ_ONLY_REASON } from '../utils/access';

const EVENT_WORDS = {
  saved: 'Bait saved',
  reopened: 'Reopened for editing (chains or genome changed)',
  checked_against_genome: 'Chains checked against the genome',
  chimera_acknowledged: 'Chimera warning acknowledged',
  confirmed: 'Bait confirmed',
  model_loaded: 'Model loaded',
  model_accepted: 'Model accepted',
  model_removed: 'Model removed',
  genome_set: 'Genome set'
};

// A line of the history; a genome change says from what to what, and how.
function eventText(e) {
  const d = e.detail || {};
  if (e.event !== 'genome_set') return EVENT_WORDS[e.event] || e.event;
  const how = d.via === 'chain' ? `from the UniProt entry ${d.fromAccession}` : 'by hand';
  return `Genome ${d.from ? `changed from ${d.from} to` : 'set to'} ${d.to || 'none'}${d.to ? ` (${how})` : ''}`;
}

// How many of the draft's chains are reviewed and unreviewed UniProt entries,
// and how many are neither: own sequences, or an accession not fetched yet.
function chainSplit(chains) {
  const status = chains.map(c => (c.origin === 'uniprot' && c.info && c.info.accession === c.accession.trim().toUpperCase() ? c.info.reviewed : undefined));
  const reviewed = status.filter(r => r === true).length;
  const unreviewed = status.filter(r => r === false).length;
  const own = chains.filter(c => c.origin === 'sequence').length;
  const waiting = chains.length - reviewed - unreviewed - own;
  return [
    `${reviewed} reviewed, ${unreviewed} unreviewed`,
    own ? `${own} own sequence${own === 1 ? '' : 's'} (neither)` : '',
    waiting ? `${waiting} not fetched yet` : ''
  ].filter(Boolean).join('; ');
}

function normalizedAccession(chain) {
  return chain.origin === 'uniprot' ? chain.accession.trim().toUpperCase() : null;
}

function snapshotOf(draft) {
  return JSON.stringify({
    name: draft.name.trim(),
    chains: draft.chains.map(c => [c.origin, normalizedAccession(c), c.sequence, Number(c.copies) || 1, c.label.trim()]),
    genome: draft.genome ? draft.genome.upid : null
  });
}

let keyCounter = 0;
function newKey() {
  keyCounter += 1;
  return `chain-${keyCounter}`;
}

function blankChain() {
  return { key: newKey(), origin: 'uniprot', accession: '', sequence: '', copies: 1, label: '', info: null, saved: null };
}

function chainFromSaved(c) {
  return {
    key: newKey(),
    origin: c.origin,
    accession: c.accession || '',
    sequence: c.sequence,
    copies: c.copies,
    label: c.label,
    info: c.uniprot ? { ...c.uniprot, accession: c.accession, sequence: c.originalSequence } : null,
    saved: { accession: c.accession, sequence: c.sequence, validation: c.validation, editSummary: c.editSummary }
  };
}

function draftFrom(payload) {
  const target = payload.target;
  if (!target) return { name: payload.project.name, chains: [blankChain()], genome: null };
  return { name: target.name, chains: target.chains.map(chainFromSaved), genome: target.genome };
}

// targetId null = a new target that has not been saved yet.
function TargetEditor({ coreApi, projectId, targetId, canEdit, onChanged, onSaved }) {
  const { api } = coreApi;
  const [payload, setPayload] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  // Counts library downloads that landed, so the checks are made again.
  const [landed, setLanded] = useState(0);
  // Whether the chains' protein search shows reviewed entries only: one choice per user.
  const [reviewedOnly, setReviewedOnly] = usePageState('bait:search-reviewed-only', false, v => typeof v === 'boolean');
  const [acknowledged, setAcknowledged] = useState(false);
  const mounted = useRef(true);
  // Where this target's unsaved edits are remembered (per user, per target).
  const stateKey = `sp-target:${projectId}:${targetId || 'new'}`;
  const memory = usePageDraft(`${stateKey}:draft`);

  useEffect(() => {
    // Set again here: development builds run effects, clean them up, then run them again.
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const apply = useCallback((data, created) => {
    const next = draftFrom(data);
    memory.forget(); // saved: nothing unsaved is left to remember
    setPayload(data);
    setDraft(next);
    setSaved(snapshotOf(next));
    setAcknowledged(false);
    if (created && onSaved) onSaved(data.target.id);
    else if (onChanged) onChanged();
  }, [onChanged, onSaved, memory]);

  useEffect(() => {
    setPayload(null);
    setDraft(null);
    setError('');
    // A new target starts blank; the project's own record gives its name
    // and the chimera warning text.
    const request = targetId
      ? api.get(`/alphapulldown/targets/${targetId}`)
      : api.get(`/alphapulldown/projects/${projectId}/targets`).then(res => ({
        data: { project: res.data.project, readOnly: res.data.readOnly, readOnlyReason: res.data.readOnlyReason, ownerName: '', target: null, chimeraWarning: res.data.chimeraWarning }
      }));
    request
      .then(res => (canEdit === false ? { data: { ...res.data, readOnly: true, readOnlyReason: READ_ONLY_REASON } } : res))
      .then(res => {
        const next = draftFrom(res.data);
        const baseline = snapshotOf(next);
        // Unsaved edits the user left behind come back, but only when the
        // saved target they were made on has not changed since.
        const kept = res.data.readOnly ? null : memory.restore(baseline);
        let shown = next;
        if (kept && Array.isArray(kept.chains) && kept.chains.length > 0) {
          const restored = {
            name: String(kept.name || ''),
            chains: kept.chains.map(c => ({ ...c, key: newKey() })),
            genome: kept.genome || null
          };
          if (snapshotOf(restored) !== baseline) shown = restored;
        }
        setPayload(res.data);
        setDraft(shown);
        setSaved(baseline);
      })
      .catch(err => setError(err.response?.data?.error || err.message));
  }, [api, projectId, targetId, memory, canEdit]);

  // Remember unsaved edits as they are made; forget them once saved or reverted.
  useEffect(() => {
    if (!payload || !draft || payload.readOnly) return;
    memory.remember(saved, { name: draft.name, chains: draft.chains, genome: draft.genome }, snapshotOf(draft) === saved);
  }, [payload, draft, saved, memory]);

  // The genome follows the first UniProt chain, and the chains are checked as they stand.
  const dirtyNow = !!draft && !!payload && !payload.readOnly && snapshotOf(draft) !== saved;
  const genomeState = useGenomeFromChains({ api, draft, setDraft, enabled: !!payload && !payload.readOnly, check: dirtyNow, landed });

  if (error && !payload) return <p className={shared.errorText}>{error}</p>;
  if (!payload || !draft) return <div className={shared.empty}>Loading...</div>;

  const readOnly = payload.readOnly;
  const target = payload.target;
  const dirty = snapshotOf(draft) !== saved;
  const base = target ? `/alphapulldown/targets/${target.id}` : null;
  const unsavedChains = draft.chains.filter(c => c.origin === 'uniprot' && c.accession.trim() && !c.sequence.trim()).length;

  function run(label, request, created = false) {
    setBusy(label);
    setError('');
    return request()
      .then(res => { apply(res.data, created); return res.data; })
      .catch(err => { setError(err.response?.data?.error || err.message); return null; })
      .finally(() => { if (mounted.current) setBusy(''); });
  }

  function changeChain(index, patch) {
    setDraft(prev => ({ ...prev, chains: prev.chains.map((c, i) => (i === index ? { ...c, ...patch } : c)) }));
  }

  function save() {
    const body = {
      name: draft.name.trim(),
      chains: draft.chains.map(c => ({
        origin: c.origin,
        accession: normalizedAccession(c) || undefined,
        sequence: c.sequence,
        copies: c.copies,
        label: c.label
      })),
      genome: draft.genome
        ? {
          upid: draft.genome.upid, input: draft.genome.input || '', via: draft.genome.via || 'search',
          fromAccession: draft.genome.fromAccession || undefined, suggested: draft.genome.suggested || undefined
        }
        : null
    };
    if (target) run('save', () => api.put(base, body));
    else run('save', () => api.post(`/alphapulldown/projects/${projectId}/targets`, body), true);
  }

  // The genome's proteome has landed in the library: check against it.
  function genomeReady() {
    setLanded(n => n + 1);
    if (!dirty && needsLibrary) run('check', () => api.post(`${base}/validate`, {}));
  }

  const chimera = target ? target.chimera : null;
  const needsLibrary = !!target && target.chains.some(c => c.validation && c.validation.basis === 'library_missing');
  const canConfirm = !readOnly && !!target && !dirty && target.problems.length === 0 && (!chimera.flagged || acknowledged);
  const { pick, preview } = genomeState;
  const unconfirmedNow = dirty && preview && preview.chimera.flagged ? preview.chimera.chains : [];
  const offered = pick && pick.genome && draft.genome && draft.genome.upid !== pick.genome.upid ? pick : null;
  const firstAccession = (target ? target.chains : []).map(c => c.accession).find(Boolean) || '';

  return (
    <div>
      {readOnly && (
        <div className={shared.warningBanner}>
          <span>{`Read-only${payload.ownerName ? ` (bait made by ${payload.ownerName})` : ''}. ${payload.readOnlyReason || 'You cannot change this project.'}`}</span>
        </div>
      )}
      {payload.itemWarning && <p className={shared.errorText}>{payload.itemWarning}</p>}
      {!readOnly && payload.ownerName && <p className={shared.hint}>{`Made by ${payload.ownerName}. Everyone with write access to this project can change it.`}</p>}

      <div className={shared.panel}>
        <h3 className={shared.panelTitle}>
          {'Bait '}
          {target ? (
            <span className={`${shared.chip} ${target.status === 'confirmed' ? shared.chipGreen : shared.chipAmber}`}>
              {target.status === 'confirmed' ? `confirmed ${formatDateTime(target.confirmedAt)}` : 'draft - saved, not confirmed'}
            </span>
          ) : <span className={`${shared.chip} ${shared.chipAmber}`}>not saved yet</span>}
          <HelpIcon page="target" anchor="chains" label="Help on chains" />
        </h3>
        <p className={shared.hint}>
          The protein or complex you are interested in: one chain or several. Start each chain from a UniProt ID or from your own sequence.
          The sequence in each box is exactly what is used, so edit it if you need to (for example to remove a signal peptide).
        </p>
        <div className={shared.controls}>
          <label className={shared.checkboxField}>
            <span><HelpTip tab="target" tipKey="bait_name">Bait name</HelpTip></span>
            <input className={shared.inputWide} type="text" value={draft.name} maxLength={255} disabled={readOnly} onChange={e => setDraft(prev => ({ ...prev, name: e.target.value }))} />
          </label>
        </div>
        <p className={shared.hint}>{`Bait chains: ${chainSplit(draft.chains)}.`}</p>
        {draft.chains.map((chain, index) => (
          <TargetChain
            key={chain.key}
            api={api}
            chain={chain}
            index={index}
            count={draft.chains.length}
            readOnly={readOnly}
            preview={dirty && preview ? preview.chains[index] : null}
            reviewedOnly={reviewedOnly}
            onReviewedOnly={setReviewedOnly}
            onChange={patch => changeChain(index, patch)}
            onRemove={() => setDraft(prev => ({ ...prev, chains: prev.chains.filter((c, i) => i !== index) }))}
          />
        ))}
        {!readOnly && (
          <div className={shared.controls}>
            <button type="button" className={shared.btnBlue} disabled={draft.chains.length >= 20} onClick={() => setDraft(prev => ({ ...prev, chains: [...prev.chains, blankChain()] }))}>
              + Add a chain
            </button>
          </div>
        )}
      </div>

      <div className={shared.panel}>
        <h3 className={shared.panelTitle}>Genome (source organism) <HelpIcon page="target" anchor="genome" label="Help on the genome" /></h3>
        <p className={shared.hint}>
          The proteome the bait comes from, taken by itself from the first chain started from a UniProt ID; you can change it by hand. Each chain is
          checked against it, and the candidates will be picked from it. A chain that cannot be confirmed in this genome is flagged.
        </p>
        {genomeState.busy && <p className={shared.hint}>{genomeState.busy}</p>}
        {genomeState.error && <p className={shared.errorText}>{genomeState.error}</p>}
        {!readOnly && pick && !pick.genome && <div className={shared.warningBanner}><span>{pick.reason}</span></div>}
        {draft.genome && draft.genome.via === 'chain' && (
          <p className={shared.hint}>
            {`Taken from UniProt entry ${draft.genome.fromAccession}${pick && pick.accession === draft.genome.fromAccession && pick.reason ? `: ${pick.reason}` : ''}.`}
          </p>
        )}
        {!readOnly && offered && (
          <div className={shared.controls}>
            <span className={shared.muted}>{`The entry ${offered.accession} belongs to ${offered.genome.organism} (${offered.genome.upid}).`}</span>
            <button type="button" className={shared.btnGray} onClick={genomeState.takePick}>Use that proteome</button>
          </div>
        )}
        {draft.genome && <GenomeStatus key={draft.genome.upid} api={api} genome={draft.genome} readOnly={readOnly} onReady={genomeReady} />}
        {unconfirmedNow.length > 0 && (
          <div className={styles.chimera}>
            <p><strong><HelpTip tab="target" tipKey="chimera" anchor="chimera">Chimeric complex.</HelpTip></strong></p>
            <p>{payload.chimeraWarning}</p>
            <p>{`Not confirmed in the genome: ${unconfirmedNow.join(', ')}.`}</p>
          </div>
        )}
        <TargetGenome
          api={api}
          stateKey={stateKey}
          genome={draft.genome}
          chains={draft.chains}
          readOnly={readOnly}
          onChoose={genome => setDraft(prev => ({
            ...prev,
            genome: { ...genome, suggested: pick && pick.genome ? { upid: pick.genome.upid, accession: pick.accession } : undefined }
          }))}
        />
      </div>

      {!readOnly && (
        <div className={shared.controls}>
          <button type="button" className={shared.btnGreen} onClick={save} disabled={!!busy || (!dirty && !!target) || unsavedChains > 0 || draft.chains.some(c => !c.sequence.trim())}>
            {busy === 'save' ? 'Saving...' : 'Save bait'}
          </button>
          {target && <button type="button" className={shared.btnGray} onClick={() => run('check', () => api.post(`${base}/validate`, {}))} disabled={!!busy || dirty}>Check against the genome again</button>}
          {dirty && <span className={shared.muted}>Unsaved changes. Saving also checks every chain against the genome.</span>}
          {!dirty && target && <span className={shared.muted}>{`Saved ${formatDateTime(target.updatedAt)}. Checked ${formatDateTime(target.validatedAt) || 'not yet'}.`}</span>}
        </div>
      )}
      {error && <p className={shared.errorText}>{error}</p>}

      <div className={shared.panel}>
        <h3 className={shared.panelTitle}>3D model of the bait (optional) <HelpIcon page="target" anchor="model" label="Help on the model" /></h3>
        <p className={shared.hint}>
          A PDB entry, an AlphaFold database model, a model you ran with ABCFold, or your own file. It is checked against the chains and kept with the
          bait, but it is not used for folding: the bait and the candidates will be folded together.
        </p>
        <TargetModel
          api={api}
          stateKey={stateKey}
          targetId={target ? target.id : null}
          canChange={!!target && !dirty}
          model={target ? target.model : null}
          firstAccession={firstAccession}
          readOnly={readOnly}
          onPayload={apply}
        />
      </div>

      <div className={shared.panel}>
        <h3 className={shared.panelTitle}>Confirm the bait <HelpIcon page="target" anchor="confirm" label="Help on confirming" /></h3>
        {target && target.status === 'confirmed' && (
          <p className={shared.hint}>
            {'The bait is confirmed and the Candidates tab is open. Changing its chains or genome and saving reopens it for confirmation.'}
          </p>
        )}
        {target && target.problems.length > 0 && (
          <ul className={shared.details}>{target.problems.map(p => <li key={p}>{p}</li>)}</ul>
        )}
        {target && chimera.flagged && (
          <div className={styles.chimera}>
            <p><strong><HelpTip tab="target" tipKey="chimera" anchor="chimera">Chimeric complex.</HelpTip></strong></p>
            <p>{payload.chimeraWarning}</p>
            <p>{`Not confirmed in the genome: ${chimera.chains.join(', ')}.`}</p>
            {chimera.acknowledged ? (
              <p>{`Acknowledged ${formatDateTime(chimera.acknowledged.at)} and recorded with the bait.`}</p>
            ) : !readOnly && (
              <label className={shared.checkboxField}>
                <input type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)} disabled={dirty} />
                <span>I understand this complex is chimeric and its results need a huge grain of salt. Go ahead.</span>
              </label>
            )}
          </div>
        )}
        {!readOnly && target && target.status !== 'confirmed' && (
          <div className={shared.controls}>
            <button
              type="button"
              className={shared.btnGreen}
              disabled={!canConfirm || !!busy}
              onClick={() => run('confirm', () => api.post(`${base}/confirm`, { acknowledgeChimera: acknowledged }))}
            >
              {busy === 'confirm' ? 'Confirming...' : 'Confirm bait'}
            </button>
            {dirty && <span className={shared.muted}>Save your changes first.</span>}
          </div>
        )}
        {!target && <p className={shared.hint}>Save the bait to be able to confirm it.</p>}
      </div>

      {target && (
        <div className={shared.panel}>
          <h3 className={shared.panelTitle}>Record for the methods <HelpIcon page="target" anchor="methods" label="Help on the methods text" /></h3>
          <p className={styles.recordText}>{target.methods}</p>
          <details>
            <summary className={shared.muted}>{`History (${target.events.length})`}</summary>
            <ul className={styles.events}>
              {target.events.map(e => <li key={e.id}>{`${formatDateTime(e.at)} - ${eventText(e)}`}</li>)}
            </ul>
          </details>
        </div>
      )}
    </div>
  );
}

export default TargetEditor;
