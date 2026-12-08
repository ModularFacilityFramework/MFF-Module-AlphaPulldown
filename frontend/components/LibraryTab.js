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
import ProteomeCard from './ProteomeCard';
import ProteomeWindow from './ProteomeWindow';
import DownloadsPanel from './DownloadsPanel';
import styles from '../styles/SequencesTab.module.css';
import { HelpIcon, HelpTip } from '../utils/help';
import { useWriteAccess } from '../utils/access';
import { count } from '../utils/libraryFormat';
import { isGoing } from '../utils/featureRuns';

const POLL_MS = 2000;
const RUNS_POLL_MS = 15000;
const isUpidOrNull = v => v === null || /^UP\d{9}$/.test(v);
const isTextOrNull = v => v === null || typeof v === 'string';

// canAdminister: whether the server lets this person remove a release.
function LibraryTab({ coreApi, canAdminister, canEdit }) {
  const { api } = coreApi;
  const canWrite = useWriteAccess(coreApi);
  const [library, setLibrary] = useState(null);
  const [suggested, setSuggested] = useState(null);
  const [downloads, setDownloads] = useState(null); // null: not read yet
  const [error, setError] = useState('');
  const [removeError, setRemoveError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  // Search text, results, the opened card and the isoform choice are remembered per user.
  const [query, setQuery] = usePageState('library:query', '');
  // The results themselves are too many to keep; the words searched for are kept,
  // and asked again (the server remembers the answer) when the page comes back.
  const [searchedFor, setSearchedFor] = usePageState('library:search-text', null, isTextOrNull);
  const [found, setFound] = useState(null);
  const [open, setOpen] = usePageState('library:open-upid', null, isUpidOrNull);
  const [isoforms, setIsoforms] = usePageState('library:isoforms', false);
  const [finding, setFinding] = useState(false);
  const foundOnce = useRef(false);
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
  const forStaff = node => (canDownload ? node : <span className={styles.muted}>Only staff can download proteomes.</span>);

  const runSearch = useCallback(q => {
    setFinding(true);
    setError('');
    return api.get('/alphapulldown/library/search', { params: { q } })
      .then(res => { setSearchedFor(q); setFound({ q, results: res.data.results, total: res.data.total, referenceTotal: res.data.referenceTotal, next: res.data.next || '' }); })
      .catch(err => setError(err.response?.data?.error || err.message))
      .finally(() => setFinding(false));
  }, [api, setSearchedFor]);

  useEffect(() => { if (searchedFor && !foundOnce.current) { foundOnce.current = true; runSearch(searchedFor); } }, [searchedFor, runSearch]);

  function find(e) {
    e.preventDefault();
    const q = query.trim();
    if (q) runSearch(q);
  }

  // The next page of what the last search found.
  function findMore() {
    if (!found || !found.next) return;
    setFinding(true);
    setError('');
    api.get('/alphapulldown/library/search', { params: { q: found.q, more: found.next } })
      .then(res => setFound({ ...found, results: [...found.results, ...res.data.results], next: res.data.next || '' }))
      .catch(err => setError(err.response?.data?.error || err.message))
      .finally(() => setFinding(false));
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

  if (!library) return <div className={styles.empty}>{error || 'Loading...'}</div>;

  const rows = proteomeRows({ listed: suggested, held: library.proteomes, found, query });
  const searched = !!found && found.q === query.trim();

  return (
    <div>
      {!library.configured && (
        <p className={styles.warningBanner}>
          {library.problem}
          {' Until it is set the library cannot hold or read any proteome; you can still search UniProt and read ID cards.'}
        </p>
      )}
      {library.geneticDb && !library.geneticDb.configured && (
        <p className={styles.warningBanner}>{`${library.geneticDb.problem} The AlphaPulldown step will need it.`}</p>
      )}
      <p className={styles.hint}>
        {'One copy of each UniProt proteome, shared by everyone, with the features built from it. '}
        {'A new UniProt release is added next to the old one, never over it. '}
        {'What is shown about a proteome is what UniProt says. A size is what a downloaded proteome takes on disk; otherwise it is marked "estimate".'}
      </p>
      {error && <p className={styles.errorText}>{error}</p>}

      <DownloadsPanel downloads={downloads || []} held={library.proteomes} startFor={startFor} onRestart={restart} canDownload={canDownload} />

      <h4 className={styles.sectionTitle}>Proteomes <HelpIcon page="library" anchor="table" label="Help on the table" /></h4>
      <form className={styles.controls} onSubmit={find}>
        <input
          className={styles.inputWide}
          type="text"
          placeholder="Organism name, taxon id or proteome id (UP...)"
          value={query}
          onChange={e => setQuery(e.target.value)}
          aria-label="Search proteomes"
        />
        <button type="submit" className={styles.btnBlue} disabled={finding || !query.trim()}>{finding ? 'Searching...' : 'Search UniProt'}</button>
        <HelpTip tab="library" tipKey="search" anchor="find" />
        {(query || found) && <button type="button" className={styles.btnGray} onClick={() => { setQuery(''); setFound(null); setSearchedFor(null); }}>Show all</button>}
      </form>

      <ProteinSetHelp />

      <p className={styles.hint}>
        Click a proteome to open its ID card. The EMBL mark means EMBL has precomputed AlphaPulldown features for it; they are AlphaFold 2 ones and do not replace the AlphaFold 3 ones this module will use.
      </p>
      {!suggested && <p className={styles.hint}>Asking UniProt for the suggested proteomes...</p>}
      {rows.length > 0 ? (
        <ProteomeList rows={rows} runsOf={runsOf} canCompute={upid => !!runs && heldReleases(library.proteomes, upid).length > 0} statusFor={statusFor} sizeFor={sizeFor} buttonFor={buttonFor} openUpid={open} onOpen={show} onDownload={download} forStaff={forStaff} />
      ) : (
        query.trim() && (
          <p className={styles.empty}>{searched ? 'No proteomes found.' : 'None of the listed proteomes matches. Press Search UniProt to look further.'}</p>
        )
      )}

      {found && found.total > 0 && (
        <p className={styles.hint} data-search-count>
          {`${count(found.total)} proteomes match "${found.q}" (${count(found.referenceTotal || 0)} reference); ${count(found.results.length)} loaded, ${count(rows.length)} shown. Type in the box to narrow the list.`}
          {found.next && <>{' '}<button type="button" className={styles.btnGray} onClick={findMore} disabled={finding}>{finding ? 'Loading...' : `Show ${count(Math.min(200, found.total - found.results.length))} more`}</button></>}
        </p>
      )}

      {open && (
        <ProteomeWindow upid={open} onClose={() => show(null)}>
          {removeError && <p className={styles.errorText}>{removeError}</p>}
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
        </ProteomeWindow>
      )}
    </div>
  );
}

export default LibraryTab;
