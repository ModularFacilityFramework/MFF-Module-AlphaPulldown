// Library tab: the proteomes every MFF-core user shares - one copy per
// UniProt release, never one per user - and the feature sets built from them.
// Everyone can look, search UniProt and read a proteome's ID card; staff download
// a proteome (a release the library already holds is never downloaded again)
// and developers and administrators remove one. One table lists the suggested proteomes, those held and what
// a search found; a row opens the ID card in a window. Downloads run in the
// backend and go on when the page is left. The library folder is set in core's
// .env, not here. Only ever touches core through the coreApi prop.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePageState } from '../utils/pageState';
import { buttonState, heldReleases, isDownloading, latestDownload, libraryStatus, sizeOnDisk } from '../utils/releaseState';
import { proteomeRows } from '../utils/proteomeRows';
import { hasUnsettledStarts, settleStarts, startDownload, startedIds, startOf, useDownloadStarts } from '../utils/downloadStarts';
import ProteinSetHelp from './ProteinSetHelp';
import ProteomeList from './ProteomeList';
import PrecomputeSummary from './PrecomputeSummary';
import ProteomeCard from './ProteomeCard';
import DownloadsPanel from './DownloadsPanel';
import styles from '../styles/SequencesTab.module.css';
import { HelpIcon, HelpTip } from '../utils/help';
import { useWriteAccess } from '../utils/access';
import { useProteomeSearch } from '../utils/proteomeSearch';
import ProteomeSearchSummary from './ProteomeSearchSummary';
import { isGoing } from '../utils/featureRuns';

const POLL_MS = 2000;
const RUNS_POLL_MS = 15000;
const isUpidOrNull = v => v === null || /^UP\d{9}$/.test(v);

// canAdminister: whether the server lets this person remove a release.
function LibraryTab({ coreApi, canAdminister, canEdit }) {
  const { api } = coreApi;
  const { Dialog } = coreApi.ui;
  const canWrite = useWriteAccess(coreApi);
  const [library, setLibrary] = useState(null);
  const [suggested, setSuggested] = useState(null);
  const [downloads, setDownloads] = useState(null); // null: not read yet
  const [error, setError] = useState('');
  const [removeError, setRemoveError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  // Search text, results, the opened card and the isoform choice are remembered per user.
  const [query, setQuery] = usePageState('library:query', '');
  const search = useProteomeSearch(api, 'library:search-text');
  const { found, finding } = search;
  const [open, setOpen] = usePageState('library:open-upid', null, isUpidOrNull);
  const [isoforms, setIsoforms] = usePageState('library:isoforms', false);
  // The feature runs; null for someone who may not precompute features.
  const [runs, setRuns] = useState(null);

  const loadRuns = useCallback(() => api.get('/alphapulldown/feature-runs')
    .then(res => setRuns(res.data.runs || []))
    .catch(err => { if (err.response?.status === 403) setRuns(null); }), [api]);
  useEffect(() => { loadRuns(); }, [loadRuns]);
  const computing = (runs || []).some(isGoing);
  useEffect(() => {
    if (!computing) return undefined;
    const timer = setInterval(loadRuns, RUNS_POLL_MS);
    return () => clearInterval(timer);
  }, [computing, loadRuns]);

  const load = useCallback(() => api.get('/alphapulldown/library')
    .then(res => setLibrary(res.data))
    .catch(err => setError(err.response?.data?.error || err.message)), [api]);
  const loadSuggested = useCallback(() => api.get('/alphapulldown/library/suggested')
    .then(res => setSuggested(res.data.results))
    .catch(err => setError(err.response?.data?.error || err.message)), [api]);

  // The downloads. When one that was watched has ended, the library is read
  // before the list is shown, so a button goes from "Downloading…" straight to
  // "Up to date".
  const watched = useRef([]);
  const loadDownloads = useCallback(() => api.get('/alphapulldown/library/downloads')
    .then(res => {
      const list = res.data.downloads || [];
      const ids = [...watched.current, ...startedIds()];
      const ended = list.some(d => d.state !== 'downloading' && ids.includes(d.id));
      const show = () => {
        watched.current = list.filter(d => d.state === 'downloading').map(d => d.id);
        setDownloads(list);
        settleStarts(list);
      };
      if (!ended) return show();
      return load().then(() => {
        show();
        loadSuggested();
        setReloadKey(k => k + 1);
      });
    })
    .catch(() => setDownloads(prev => prev || [])), [api, load, loadSuggested]);

  useEffect(() => { load(); }, [load]);
  // On opening, and after each click and its answer.
  const clicks = useDownloadStarts();
  useEffect(() => { loadDownloads(); }, [loadDownloads, clicks]);
  const configured = !!library && library.configured;
  useEffect(() => { if (configured || library) loadSuggested(); }, [configured, library, loadSuggested]);

  const watching = (downloads || []).some(d => d.state === 'downloading') || hasUnsettledStarts();
  useEffect(() => {
    if (!watching) return undefined;
    const timer = setInterval(loadDownloads, POLL_MS);
    return () => clearInterval(timer);
  }, [watching, loadDownloads]);

  // Only staff download; the server says who they are and checks again.
  const canDownload = !!(library && library.canDownload) && canEdit !== false;
  const forStaff = node => (canDownload ? node : <span className="mff-muted">Only staff can download proteomes.</span>);

  function find(e) {
    e.preventDefault();
    const q = query.trim();
    if (q) search.search(q);
  }

  function download(upid) {
    startDownload(api, upid, isoforms);
  }

  function restart(d) {
    startDownload(api, d.upid, d.isoforms);
  }

  // The download button of a proteome; unusable until the downloads are read.
  function buttonFor(upid) {
    const state = buttonState({
      releases: heldReleases(library.proteomes, upid),
      current: library.currentRelease,
      isoforms,
      download: latestDownload(downloads, upid, isoforms),
      start: startOf(upid, isoforms)
    });
    return downloads === null ? { ...state, disabled: true } : state;
  }

  function startFor(d) {
    const start = startOf(d.upid, d.isoforms);
    return { busy: isDownloading(latestDownload(downloads, d.upid, d.isoforms), start), error: (start && start.error) || '' };
  }

  function statusFor(upid) {
    return libraryStatus({
      proteomes: library.proteomes,
      upid,
      current: library.currentRelease,
      isoforms,
      downloading: isDownloading(latestDownload(downloads, upid, isoforms), startOf(upid, isoforms))
    });
  }

  // The real size of a downloaded proteome; UniProt gives none, so otherwise an estimate.
  function sizeFor(row) {
    const disk = sizeOnDisk(library.proteomes, row.upid, isoforms);
    return disk ? { bytes: disk, estimate: false } : { bytes: row.estimatedBytes || null, estimate: true };
  }

  function show(upid) {
    setRemoveError('');
    setOpen(upid);
  }

  function remove(h) {
    setRemoveError('');
    api.delete(`/alphapulldown/library/proteomes/${h.files[0].id}`)
      .then(() => Promise.all([load(), loadSuggested()]).then(() => setReloadKey(k => k + 1)))
      .catch(err => setRemoveError(err.response?.data?.error || err.message));
  }

  // The latest run of each held release of a proteome.
  const runsOf = upid => (runs || []).filter(r => r.upid === upid);

  if (!library) return <div className="mff-empty">{error || 'Loading...'}</div>;

  const rows = proteomeRows({ listed: suggested, held: library.proteomes, found, query });
  const searched = !!found && found.q === query.trim();

  return (
    <div>
      <PrecomputeSummary api={api} held={library.proteomes} onOpen={show} />
      {!library.configured && (
        <p className="mff-warning">
          {library.problem}
          {' Until it is set the library cannot hold or read any proteome; you can still search UniProt and read ID cards.'}
        </p>
      )}
      {library.geneticDb && !library.geneticDb.configured && (
        <p className="mff-warning">{`${library.geneticDb.problem} The AlphaPulldown step will need it.`}</p>
      )}
      <p className="mff-hint">
        {'One copy of each UniProt proteome, shared by everyone, with the features built from it. '}
        {'A new UniProt release is added next to the old one, never over it. '}
        {'What is shown about a proteome is what UniProt says. A size is what a downloaded proteome takes on disk; otherwise it is marked "estimate".'}
      </p>
      {error && <p className="mff-danger-text">{error}</p>}

      <DownloadsPanel downloads={downloads || []} held={library.proteomes} startFor={startFor} onRestart={restart} canDownload={canDownload} />

      <div className="mff-box-head"><h4 className="mff-box-title">Proteomes <HelpIcon page="library" anchor="table" label="Help on the table" /></h4></div>
      <form className="mff-toolbar" onSubmit={find}>
        <input
          className={`mff-input ${styles.inputWide}`}
          type="text"
          placeholder="Organism name, taxon id or proteome id (UP...)"
          value={query}
          onChange={e => setQuery(e.target.value)}
          aria-label="Search proteomes"
        />
        <button type="submit" className="mff-btn mff-btn-primary" disabled={finding || !query.trim()}>{finding ? 'Searching...' : 'Search UniProt'}</button>
        <HelpTip tab="library" tipKey="search" anchor="find" />
        {(query || found) && <button type="button" className="mff-btn" onClick={() => { setQuery(''); search.clear(); }}>Show all</button>}
      </form>

      <ProteinSetHelp />

      <p className="mff-hint">
        Click a proteome to open its ID card. The EMBL mark means EMBL has precomputed AlphaPulldown features for it; they are AlphaFold 2 ones and do not replace the AlphaFold 3 ones this module will use.
      </p>
      {!suggested && <p className="mff-hint">Asking UniProt for the suggested proteomes...</p>}
      {rows.length > 0 ? (
        <ProteomeList rows={rows} runsOf={runsOf} canCompute={upid => !!runs && heldReleases(library.proteomes, upid).length > 0} statusFor={statusFor} sizeFor={sizeFor} buttonFor={buttonFor} openUpid={open} onOpen={show} onDownload={download} forStaff={forStaff} />
      ) : (
        query.trim() && (
          <p className="mff-empty">{searched ? 'No proteomes found.' : 'None of the listed proteomes matches. Press Search UniProt to look further.'}</p>
        )
      )}

      <ProteomeSearchSummary found={found} shown={rows.length} finding={finding} onMore={search.more} />
      {search.error && <p className="mff-danger-text">{search.error}</p>}

      {open && (
        <Dialog title="ID card" onClose={() => show(null)} width={1400}>
          {removeError && <p className="mff-danger-text">{removeError}</p>}
          <ProteomeCard
            key={open}
            api={api}
            upid={open}
            canManage={!!canAdminister && canEdit !== false}
            canRun={canWrite('precompute')}
            isoforms={isoforms}
            onIsoforms={setIsoforms}
            buttonFor={buttonFor}
            onDownload={download}
            onRemove={remove}
            forStaff={forStaff}
            reloadKey={reloadKey}
            runs={runs}
            onRunsChanged={loadRuns}
          />
        </Dialog>
      )}
    </div>
  );
}

export default LibraryTab;
