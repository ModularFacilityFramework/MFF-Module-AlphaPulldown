// The bait's genome as it stands: its name and proteome id, how many of its
// proteins are reviewed and unreviewed, UniProt's warnings, and whether the
// shared library holds it. A genome taken from a chain's UniProt entry that
// the library does not hold is downloaded at once, with progress; a very large
// one asks first. onReady is called when the download has landed.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { count, formatBytes, splitText, releaseText } from '../utils/libraryFormat';
import { VERY_LARGE_PROTEINS } from '../utils/releaseState';
import shared from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';

const POLL_MS = 2000;

function GenomeStatus({ api, genome, readOnly, onReady }) {
  const { upid } = genome;
  const auto = genome.via === 'chain';
  const [info, setInfo] = useState(null); // the proteome's card, warnings, held releases
  const [library, setLibrary] = useState(null);
  const [download, setDownload] = useState(undefined); // undefined: not asked yet; null: none
  const [error, setError] = useState('');
  const started = useRef('');
  const ready = useRef(onReady);
  ready.current = onReady;

  const loadDownload = useCallback(() => api.get('/alphapulldown/library/downloads')
    .then(res => setDownload((res.data.downloads || []).find(d => d.upid === upid && !d.isoforms) || null))
    .catch(() => setDownload(null)), [api, upid]);
  const loadInfo = useCallback(() => api.get(`/alphapulldown/library/card/${upid}`)
    .then(res => setInfo(res.data))
    .catch(err => setError(err.response?.data?.error || err.message)), [api, upid]);

  useEffect(() => {
    setInfo(null);
    setDownload(undefined);
    setError('');
    loadInfo();
    loadDownload();
    api.get('/alphapulldown/library')
      .then(res => setLibrary({ configured: res.data.configured, problem: res.data.problem }))
      .catch(err => setError(err.response?.data?.error || err.message));
  }, [api, upid, loadInfo, loadDownload]);

  const running = !!download && download.state === 'downloading';
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(loadDownload, POLL_MS);
    return () => clearInterval(timer);
  }, [running, loadDownload]);

  // A download seen running that has now finished: the library has the proteome.
  const wasRunning = useRef(false);
  const state = download ? download.state : '';
  useEffect(() => {
    if (running) {
      wasRunning.current = true;
    } else if (wasRunning.current) {
      wasRunning.current = false;
      if (state === 'done') loadInfo().then(() => ready.current && ready.current());
    }
  }, [running, state, loadInfo]);

  const start = useCallback(() => {
    setError('');
    started.current = upid;
    return api.post('/alphapulldown/library/downloads', { upid, isoforms: false })
      .then(res => { wasRunning.current = true; setDownload(res.data); return loadDownload(); })
      .catch(err => setError(err.response?.data?.error || err.message));
  }, [api, upid, loadDownload]);

  const loaded = !!info && info.card.upid === upid && !!library && download !== undefined;
  const held = loaded && info.held.length > 0 ? info.held : null;
  const large = loaded && (info.card.proteinCount || 0) >= VERY_LARGE_PROTEINS;
  const failed = !!download && (download.state === 'error' || download.state === 'interrupted');
  // Started by itself only for a genome the app took, once, never again after a failure.
  const startNow = loaded && auto && !readOnly && library.configured && !held && !running && !failed && !large && started.current !== upid;
  useEffect(() => {
    if (startNow) start();
  }, [startNow, start]);

  if (!loaded) return error ? <p className={shared.errorText}>{error}</p> : <p className={shared.hint}>Reading the proteome...</p>;
  const c = info.card;
  const split = splitText(c.reviewedCount, c.unreviewedCount);

  return (
    <div className={own.cardPanel} data-genome-status={upid}>
      <div>
        <strong>{c.organism}</strong>
        {` - proteome ${upid}`}
        {c.proteinCount ? `: ${count(c.proteinCount)} proteins${split ? `, ${split}` : ''}` : ''}
      </div>
      <div className={shared.muted}>Reviewed (Swiss-Prot) entries are curator-checked; the annotation of unreviewed (TrEMBL) ones is automatic.</div>
      {info.warnings.length > 0 && (
        <ul className={own.warnList}>{info.warnings.map(w => <li key={w.code} className={own.warnItem}>{w.text}</li>)}</ul>
      )}
      {held && <p className={shared.hint}>{`In the shared library: release ${held.map(h => releaseText(h.release)).join(', ')}.`}</p>}
      {!held && !library.configured && <p className={shared.errorText}>{`${library.problem} The proteome cannot be downloaded until then.`}</p>}
      {!held && running && (
        <div>
          <progress
            className={own.progress}
            value={download.expectedEntries ? download.entries : 0}
            max={download.expectedEntries || 1}
            aria-label={`Download of ${upid}`}
          />
          <div className={shared.hint}>
            {`Downloading into the shared library${download.expectedEntries ? `: ${count(download.entries)} of ${count(download.expectedEntries)} entries` : ''}. It goes on if you leave this page.`}
          </div>
        </div>
      )}
      {!held && !running && library.configured && (
        <div>
          {failed && <p className={shared.errorText}>{`The download did not finish${download.message ? `: ${download.message}` : '.'}`}</p>}
          <p className={shared.hint}>
            {large
              ? `Not in the shared library yet. This is a very large proteome: ${count(c.proteinCount)} proteins, about ${formatBytes(info.estimatedBytes)} to download (an estimate). Download it?`
              : `Not in the shared library yet (about ${formatBytes(info.estimatedBytes)}, an estimate). It takes all entries, reviewed and unreviewed, canonical sequences only.`}
          </p>
          {!readOnly && !startNow && <button type="button" className={shared.btnBlue} onClick={start}>{failed ? 'Start again' : 'Download it'}</button>}
        </div>
      )}
      {error && <p className={shared.errorText}>{error}</p>}
    </div>
  );
}

export default GenomeStatus;
