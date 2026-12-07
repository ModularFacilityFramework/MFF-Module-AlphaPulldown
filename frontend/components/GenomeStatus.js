// The bait's genome as it stands: its name and proteome id, how many of its
// proteins are reviewed and unreviewed, UniProt's warnings, and whether the
// shared library holds it. A genome taken from a chain's UniProt entry that
// the library does not hold is downloaded at once, with progress, whatever its
// size. The button is the Library's own. onReady is called when a download has
// landed.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { count, formatBytes, splitText, releaseText } from '../utils/libraryFormat';
import { buttonState, heldReleases, isDownloading, latestDownload } from '../utils/releaseState';
import { hasUnsettledStarts, settleStarts, startDownload, startOf, useDownloadStarts } from '../utils/downloadStarts';
import DownloadButton from './DownloadButton';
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

  const loadInfo = useCallback(() => api.get(`/alphapulldown/library/card/${upid}`)
    .then(res => setInfo(res.data))
    .catch(err => setError(err.response?.data?.error || err.message)), [api, upid]);

  // This proteome's download. When one that was watched has landed, the library
  // is read before the list is shown, so the button goes from "Downloading…"
  // straight to "Up to date" and nothing is started twice.
  const watched = useRef(0);
  const landing = useRef(0);
  const loadDownload = useCallback(() => api.get('/alphapulldown/library/downloads')
    .then(res => {
      const list = res.data.downloads || [];
      const d = latestDownload(list, upid, false);
      const click = startOf(upid, false);
      const show = () => {
        watched.current = d && d.state === 'downloading' ? d.id : 0;
        setDownload(d);
        settleStarts(list);
      };
      const landed = !!d && d.state === 'done' && (d.id === watched.current || (!!click && click.id === d.id));
      if (!landed) return show();
      if (landing.current === d.id) return undefined;
      landing.current = d.id;
      return loadInfo().then(() => {
        show();
        if (ready.current) ready.current();
      });
    })
    .catch(() => setDownload(prev => prev || null)), [api, upid, loadInfo]);

  useEffect(() => {
    setInfo(null);
    setDownload(undefined);
    setError('');
    loadInfo();
    api.get('/alphapulldown/library')
      .then(res => setLibrary({ configured: res.data.configured, problem: res.data.problem, canDownload: !!res.data.canDownload }))
      .catch(err => setError(err.response?.data?.error || err.message));
  }, [api, upid, loadInfo]);
  const clicks = useDownloadStarts();
  useEffect(() => { loadDownload(); }, [loadDownload, clicks]);

  const click = startOf(upid, false);
  const running = isDownloading(download, click);
  const watching = running || hasUnsettledStarts();
  useEffect(() => {
    if (!watching) return undefined;
    const timer = setInterval(loadDownload, POLL_MS);
    return () => clearInterval(timer);
  }, [watching, loadDownload]);

  const start = useCallback(() => {
    started.current = upid;
    startDownload(api, upid, false);
  }, [api, upid]);

  const loaded = !!info && info.card.upid === upid && !!library && download !== undefined;
  const held = loaded && info.held.length > 0 ? info.held : null;
  const failed = !!(click && click.error) || (!!download && (download.state === 'error' || download.state === 'interrupted'));
  // Started by itself only for a genome the app took, once, never again after a failure.
  const startNow = loaded && auto && !readOnly && library.canDownload && library.configured && !held && !running && !failed && started.current !== upid;
  useEffect(() => {
    if (startNow) start();
  }, [startNow, start]);

  if (!loaded) return error ? <p className={shared.errorText}>{error}</p> : <p className={shared.hint}>Reading the proteome...</p>;
  const c = info.card;
  const choice = buttonState({ releases: heldReleases(info.held, upid), current: info.currentRelease, isoforms: false, download, start: click });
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
      {running && (
        <div>
          <progress
            className={own.progress}
            value={download && download.expectedEntries ? download.entries : 0}
            max={(download && download.expectedEntries) || 1}
            aria-label={`Download of ${upid}`}
          />
          <div className={shared.hint}>
            {`Downloading into the shared library${download && download.expectedEntries ? `: ${count(download.entries)} of ${count(download.expectedEntries)} entries` : ''}. It goes on if you leave this page.`}
          </div>
        </div>
      )}
      {!held && !running && library.configured && (
        <p className={shared.hint}>{`Not in the shared library yet (about ${formatBytes(info.estimatedBytes)}, an estimate). It takes all entries, reviewed and unreviewed, canonical sequences only.`}</p>
      )}
      {!held && !running && library.configured && !library.canDownload && (
        <p className={shared.hint}>Only staff can download a proteome into the shared library. Ask staff to add it.</p>
      )}
      {!readOnly && library.configured && library.canDownload && (
        <DownloadButton
          choice={{ ...choice, disabled: choice.disabled || startNow }}
          onClick={start}
          forStaff={node => node}
        />
      )}
      {error && <p className={shared.errorText}>{error}</p>}
    </div>
  );
}

export default GenomeStatus;
