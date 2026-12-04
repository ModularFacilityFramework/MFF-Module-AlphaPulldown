// Library tab: the proteomes every MFF-core user shares - one copy per
// UniProt release, never one per user - and the feature sets built from them.
// Everyone can look, search UniProt, read a proteome's ID card and download
// it (a release the library already holds is never downloaded again); staff
// can remove one. The suggested list shows before any search. Downloads run
// in the backend and go on when the page is left. The library folder is set
// in core's .env, not here. Only ever touches core through the coreApi prop.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePageState } from '../utils/pageState';
import { SortHeader, useSortedRows } from '../utils/sortableTable';
import { formatDate } from '../utils/dates';
import { formatBytes, count, splitText, releaseText } from '../utils/libraryFormat';
import { buttonState, heldReleases, isDownloading, latestDownload } from '../utils/releaseState';
import { hasUnsettledStarts, settleStarts, startDownload, startedIds, startOf, useDownloadStarts } from '../utils/downloadStarts';
import ProteinSetHelp from './ProteinSetHelp';
import ProteomeList from './ProteomeList';
import ProteomeCard from './ProteomeCard';
import DownloadsPanel from './DownloadsPanel';
import styles from '../styles/SequencesTab.module.css';
import { HelpIcon, HelpTip } from '../utils/help';

const POLL_MS = 2000;
const isUpidOrNull = v => v === null || /^UP\d{9}$/.test(v);

// canAdminister: whether the server lets this person remove a release.
function LibraryTab({ coreApi, selection, canAdminister }) {
  // Downloading needs a project of one's own (any one): core greys the
  // buttons, with the reason, for someone who has none. The server checks too.
  const ProjectTask = (selection && coreApi.ui && coreApi.ui.ProjectTask) || null;
  const { api } = coreApi;
  const [library, setLibrary] = useState(null);
  const [suggested, setSuggested] = useState(null);
  const [emblModels, setEmblModels] = useState(null);
  const [downloads, setDownloads] = useState(null); // null: not read yet
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  // Search text, results, the opened card and the isoform choice are remembered per user.
  const [query, setQuery] = usePageState('library:query', '');
  const [found, setFound] = usePageState('library:search-results', null);
  const [open, setOpen] = usePageState('library:open-upid', null, isUpidOrNull);
  const [isoforms, setIsoforms] = usePageState('library:isoforms', false);
  const [finding, setFinding] = useState(false);

  const load = useCallback(() => api.get('/alphapulldown/library')
    .then(res => setLibrary(res.data))
    .catch(err => setError(err.response?.data?.error || err.message)), [api]);
  const loadSuggested = useCallback(() => api.get('/alphapulldown/library/suggested')
    .then(res => { setSuggested(res.data.results); setEmblModels(res.data.emblModels || []); })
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

  const forAnyProject = node => (ProjectTask ? <ProjectTask selection={selection} need="any">{node}</ProjectTask> : node);

  function find(e) {
    e.preventDefault();
    if (!query.trim()) return;
    setFinding(true);
    setError('');
    api.get('/alphapulldown/library/search', { params: { q: query.trim() } })
      .then(res => setFound(res.data.results))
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

  function remove(h) {
    setError('');
    api.delete(`/alphapulldown/library/proteomes/${h.files[0].id}`)
      .then(() => Promise.all([load(), loadSuggested()]).then(() => setReloadKey(k => k + 1)))
      .catch(err => setError(err.response?.data?.error || err.message));
  }

  const heldTable = useSortedRows(library ? library.proteomes : [], {
    organism: p => `${p.organism} ${p.strain || ''}`,
    upid: p => p.upid,
    release: { value: p => p.release, type: 'text' },
    sequences: { value: p => (p.files[0] ? p.files[0].entries : 0), type: 'number' },
    reviewed: { value: p => p.reviewedCount, type: 'number' },
    size: { value: p => p.bytesOnDisk, type: 'number' },
    added: { value: p => p.downloadedAt, type: 'date' },
    featureSets: { value: p => p.featureSets.length, type: 'number' },
    warnings: { value: p => p.warnings.length, type: 'number' }
  }, { rememberAs: 'alphapulldown.library.proteomes' });

  if (!library) return <div className={styles.empty}>{error || 'Loading...'}</div>;

  const card = open && (
    <ProteomeCard
      api={api}
      upid={open}
      canManage={!!canAdminister}
      isoforms={isoforms}
      onIsoforms={setIsoforms}
      buttonFor={buttonFor}
      onDownload={download}
      onRemove={remove}
      forAnyProject={forAnyProject}
      reloadKey={reloadKey}
    />
  );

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
        {'Everything shown about a proteome is what UniProt says; "estimate" marks sizes that UniProt does not give.'}
      </p>
      {error && <p className={styles.errorText}>{error}</p>}

      <DownloadsPanel downloads={downloads || []} held={library.proteomes} startFor={startFor} onRestart={restart} forAnyProject={forAnyProject} />

      <h4 className={styles.sectionTitle}>Find a proteome in UniProt <HelpIcon page="library" anchor="find" label="Help on finding a proteome" /></h4>
      <form className={styles.controls} onSubmit={find}>
        <input
          className={styles.inputWide}
          type="text"
          placeholder="Organism name, taxon id or proteome id (UP...)"
          value={query}
          onChange={e => setQuery(e.target.value)}
          aria-label="Search UniProt proteomes"
        />
        <button type="submit" className={styles.btnBlue} disabled={finding || !query.trim()}>{finding ? 'Searching...' : 'Search'}</button>
        <HelpTip tab="library" tipKey="search" anchor="find" />
        {found && <button type="button" className={styles.btnGray} onClick={() => setFound(null)}>Back to the suggested list</button>}
      </form>

      <ProteinSetHelp />

      {found ? (
        <>
          <h4 className={styles.sectionTitle}>{`Search results (${found.length})`}</h4>
          {found.length === 0
            ? <p className={styles.empty}>No proteomes found.</p>
            : <ProteomeList rows={found} tableKey="alphapulldown.library.search" held={library.proteomes} buttonFor={buttonFor} openUpid={open} onOpen={setOpen} onDownload={download} forAnyProject={forAnyProject} />}
        </>
      ) : (
        <>
          <h4 className={styles.sectionTitle}>Suggested proteomes <HelpIcon page="library" anchor="table" label="Help on the table" /></h4>
          {!suggested
            ? <p className={styles.empty}>Asking UniProt...</p>
            : <ProteomeList rows={suggested} tableKey="alphapulldown.library.suggested" suggested held={library.proteomes} buttonFor={buttonFor} openUpid={open} onOpen={setOpen} onDownload={download} forAnyProject={forAnyProject} />}
          {emblModels && emblModels.length > 0 && (
            <>
              <h4 className={styles.sectionTitle}>EMBL model organisms</h4>
              <p className={styles.hint}>
                The 16 organisms EMBL offers precomputed AlphaPulldown features for. Downloading here takes their UniProt proteome, not EMBL&apos;s features, which are AlphaFold 2 ones.
              </p>
              <ProteomeList rows={emblModels} tableKey="alphapulldown.library.embl" suggested held={library.proteomes} buttonFor={buttonFor} openUpid={open} onOpen={setOpen} onDownload={download} forAnyProject={forAnyProject} />
            </>
          )}
        </>
      )}
      {card}

      <h4 className={styles.sectionTitle}>In the library <HelpIcon page="library" anchor="held" label="Help on what the library holds" /></h4>
      {!library.configured ? (
        <p className={styles.empty}>The library folder is not set.</p>
      ) : library.proteomes.length === 0 ? (
        <p className={styles.empty}>Nothing yet - download a proteome above.</p>
      ) : (
        <div className={styles.tableWrapper}>
          <table className={styles.table}>
            <thead>
              <tr>
                <SortHeader table={heldTable} column="organism">Organism</SortHeader>
                <SortHeader table={heldTable} column="upid">Proteome</SortHeader>
                <SortHeader table={heldTable} column="release" label="UniProt release"><HelpTip tab="library" tipKey="release">UniProt release</HelpTip></SortHeader>
                <SortHeader table={heldTable} column="sequences" label="Proteins" className={styles.numeric}><HelpTip tab="library" tipKey="proteins">Proteins</HelpTip></SortHeader>
                <SortHeader table={heldTable} column="reviewed" label="Reviewed, unreviewed"><HelpTip tab="library" tipKey="reviewed_unreviewed">Reviewed, unreviewed</HelpTip></SortHeader>
                <SortHeader table={heldTable} column="size" className={styles.numeric}>On disk</SortHeader>
                <SortHeader table={heldTable} column="added">Added</SortHeader>
                <SortHeader table={heldTable} column="featureSets" label="Feature sets" className={styles.numeric}><HelpTip tab="library" tipKey="feature_sets">Feature sets</HelpTip></SortHeader>
                <SortHeader table={heldTable} column="warnings" label="Warnings" className={styles.numeric}><HelpTip tab="library" tipKey="warnings" anchor="warnings">Warnings</HelpTip></SortHeader>
                <th />
              </tr>
            </thead>
            <tbody>
              {heldTable.rows.map(p => (
                <tr key={`${p.upid}:${p.release}`}>
                  <td>{p.organism}{p.strain ? <div className={styles.muted}>{`strain ${p.strain}`}</div> : null}</td>
                  <td className={styles.mono}>{p.upid}</td>
                  <td>{`${releaseText(p.release)}${p.releaseDate ? ` (${formatDate(p.releaseDate)})` : ''}`}</td>
                  <td className={styles.numeric}>{count(Math.max(0, ...p.files.map(f => f.entries)))}</td>
                  <td>
                    {splitText(p.reviewedCount, p.unreviewedCount) || 'not recorded'}
                    <div className={styles.muted}>{`${p.files.some(f => f.subset === 'all') ? (p.files.some(f => f.subset === 'reviewed') ? 'sets: all, reviewed' : 'set: all') : 'set: reviewed only'}${p.isoforms ? ', with isoforms' : ', canonical'}`}</div>
                  </td>
                  <td className={styles.numeric}>{formatBytes(p.bytesOnDisk)}</td>
                  <td>{formatDate(p.downloadedAt)}</td>
                  <td className={styles.numeric}>{p.featureSets.length}</td>
                  <td className={styles.numeric}>{p.warnings.length}</td>
                  <td>
                    <button type="button" className={styles.btnBlue} onClick={() => setOpen(open === p.upid ? null : p.upid)}>
                      {open === p.upid ? 'Hide card' : 'ID card'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default LibraryTab;
