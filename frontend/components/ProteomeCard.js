// The ID card of one proteome: everything UniProt says in general about it,
// what the library holds of it and where, and the text for a methods section.
// Shown in the window a row of the proteome table opens.
import React, { useEffect, useState } from 'react';
import { formatDate, formatDateTime } from '../utils/dates';
import { formatBytes, count, percentText, splitText, releaseText, safeUrl } from '../utils/libraryFormat';
import ProteinSetHelp from './ProteinSetHelp';
import DownloadButton from './DownloadButton';
import FeatureSets from './FeatureSets';
import FeaturePanel from './features/FeaturePanel';
import styles from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';
import { HelpIcon, HelpTip } from '../utils/help';
import { SortHeader, useSortedRows } from '../utils/sortableTable';

const EXISTENCE = [['protein', 'Protein level'], ['transcript', 'Transcript level'], ['homology', 'Homology'], ['predicted', 'Predicted'], ['uncertain', 'Uncertain']];

function Grid({ rows }) {
  return (
    <div className={own.cardGrid}>
      {rows.filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([label, value]) => (
        <React.Fragment key={label}>
          <span className={own.cardLabel}>{label}</span>
          <span>{value}</span>
        </React.Fragment>
      ))}
    </div>
  );
}

// Counts as bars; `total` is what a full bar means.
function Bars({ items, total }) {
  const max = total || Math.max(1, ...items.map(i => i.count));
  return (
    <div>
      {items.map(i => (
        <div key={i.label} className={own.barRow}>
          <span>{i.label}</span>
          <div className={own.barTrack}><div className={own.barFill} style={{ width: `${Math.min(100, (100 * i.count) / max)}%` }} /></div>
          <span>{`${count(i.count)}${total ? ` (${percentText(i.count, total)})` : ''}`}</span>
          {i.reviewed !== undefined && <span className={own.barSplit}>{`${count(i.reviewed)} curated, ${count(i.count - i.reviewed)} automatic`}</span>}
        </div>
      ))}
    </div>
  );
}

function existenceItems(map) {
  return EXISTENCE.map(([key, label]) => ({ label, count: (map && map[key]) || 0 }));
}

function scoreItems(map) {
  return [5, 4, 3, 2, 1].map(score => ({ label: `Annotation score ${score}`, count: (map && map[score]) || 0 }));
}

// How many proteins UniProt names "Uncharacterized ...": counted from the
// downloaded entries when there are any, else asked of UniProt.
function uncharacterizedText(stats, facets, total) {
  const held = stats && stats.uncharacterized;
  const n = held ? held.count : facets && facets.uncharacterized;
  if (n === null || n === undefined) return '';
  const split = held ? `: ${splitText(held.reviewed, held.count - held.reviewed)}` : '';
  return `${count(n)}${total ? ` (${percentText(n, total)})` : ''}${split}`;
}

function Warnings({ warnings }) {
  if (!warnings || warnings.length === 0) return null;
  return (
    <div className={own.warnBox}>
      <strong>Worth knowing before you take it</strong>
      <ul className={own.warnList}>{warnings.map(w => <li key={w.code} className={own.warnItem}>{w.text}</li>)}</ul>
    </div>
  );
}

function statusText(c) {
  const parts = [c.proteomeType || 'Proteome'];
  if (c.redundant) parts.push(`redundant${c.redundantTo ? ` to ${c.redundantTo}` : ''}`);
  if (c.excluded) parts.push('excluded by UniProt');
  return parts.join(', ');
}

function lineageText(c) {
  return (c.lineage || []).filter(t => !t.hidden).map(t => `${t.name}${t.rank && t.rank !== 'no rank' ? ` (${t.rank})` : ''}`).join(' > ');
}

// The files of one release held in the library (all entries, reviewed only).
function FilesTable({ h }) {
  const reviewedText = f => (f.subset === 'reviewed' ? splitText(f.entries, 0) : splitText(h.reviewedCount, h.unreviewedCount));
  const table = useSortedRows(h.files, {
    file: { value: f => (f.subset === 'reviewed' ? 'Reviewed (Swiss-Prot) only' : 'All entries'), type: 'text' },
    entries: { value: f => f.entries, type: 'number' },
    split: { value: f => (f.subset === 'reviewed' ? f.entries : h.reviewedCount), type: 'number' },
    size: { value: f => f.bytes, type: 'number' },
    sha: { value: f => f.sha256, type: 'text' }
  }, { rememberAs: 'alphapulldown.library.files' });
  return (
    <div className={styles.tableWrapper}>
      <table className={styles.table}>
        <thead>
          <tr>
            <SortHeader table={table} column="file">File</SortHeader>
            <SortHeader table={table} column="entries" className={styles.numeric}>Entries</SortHeader>
            <SortHeader table={table} column="split">Reviewed, unreviewed</SortHeader>
            <SortHeader table={table} column="size" className={styles.numeric}>Size</SortHeader>
            <SortHeader table={table} column="sha">SHA-256</SortHeader>
          </tr>
        </thead>
        <tbody>
          {table.rows.map(f => (
            <tr key={f.id}>
              <td>{f.subset === 'reviewed' ? 'Reviewed (Swiss-Prot) only' : 'All entries'}</td>
              <td className={styles.numeric}>{count(f.entries)}</td>
              <td>{reviewedText(f)}</td>
              <td className={styles.numeric}>{formatBytes(f.bytes)}</td>
              <td className={styles.mono}>{f.sha256}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// The genome components (chromosomes, plasmids) of a proteome.
function ComponentsTable({ components }) {
  const table = useSortedRows(components, {
    name: { value: k => k.name, type: 'text' },
    description: { value: k => k.description, type: 'text' },
    proteins: { value: k => k.proteinCount, type: 'number' }
  }, { rememberAs: 'alphapulldown.library.components' });
  return (
    <div className={styles.tableWrapper}>
      <table className={styles.table}>
        <thead>
          <tr>
            <SortHeader table={table} column="name">Component</SortHeader>
            <SortHeader table={table} column="description">Description</SortHeader>
            <SortHeader table={table} column="proteins" className={styles.numeric}>Proteins</SortHeader>
          </tr>
        </thead>
        <tbody>
          {table.rows.map(k => <tr key={`${k.name}${k.description}`}><td>{k.name}</td><td>{k.description}</td><td className={styles.numeric}>{count(k.proteinCount)}</td></tr>)}
        </tbody>
      </table>
    </div>
  );
}

function LocalState({ h, canRemove, canRun, onRemove, removing, api, runs, onRunsChanged }) {
  const computeFrom = h.files.find(f => f.subset === 'all') || h.files[0];
  const run = (runs || []).find(r => h.files.some(f => f.id === r.proteomeId)) || null;
  const reviewed = h.files.find(f => f.subset === 'reviewed');
  return (
    <div className={own.cardPanel}>
      <h4 className={styles.sectionTitle}>{`In the library: release ${releaseText(h.release)}${h.releaseDate ? `, ${formatDate(h.releaseDate)}` : ''}`}</h4>
      <Grid rows={[
        ['Folder', <span key="p" className={styles.mono}>{h.path}</span>],
        ['Proteins held', splitText(h.reviewedCount, h.unreviewedCount) || 'reviewed and unreviewed numbers not recorded'],
        ['Sequences', h.isoforms ? 'canonical and isoforms' : 'canonical only'],
        ['Size on disk', formatBytes(h.bytesOnDisk)],
        ['Downloaded', formatDateTime(h.downloadedAt)],
        ['Source', h.source],
        ['Layout', h.legacy ? 'older layout (one folder per subset, no ID card data)' : ''],
        ['Projects using it', h.projectProteins > 0 ? `${count(h.projectProteins)} protein(s)` : 'none']
      ]}
      />
      <FilesTable h={h} />
      {!reviewed && !h.legacy && <p className={styles.hint}>This release has no reviewed (Swiss-Prot) entries, so there is no reviewed-only file.</p>}
      {runs && computeFrom && <FeaturePanel key={computeFrom.id} readOnly={canRun === false} api={api} proteomeId={computeFrom.id} run={run} onChanged={onRunsChanged} />}
      <h4 className={styles.sectionTitle}>Feature set status</h4>
      <FeatureSets sets={h.featureSets} />
      {h.citation && (
        <>
          <h4 className={styles.sectionTitle}>For your methods</h4>
          <textarea className={own.citation} readOnly value={h.citation} aria-label="Text for the methods section" />
        </>
      )}
      {h.stats && (
        <>
          <h4 className={styles.sectionTitle}>What the entries say (counted from UniProt when it was downloaded)</h4>
          <p className={styles.hint}>
            {h.stats.reviewedEntries === undefined
              ? 'How much of each count is curated or automatic was not recorded for this download.'
              : `Counted over ${count(h.stats.entries)} entries: ${splitText(h.stats.reviewedEntries, h.stats.entries - h.stats.reviewedEntries)}. "Curated" is the part from reviewed entries, "automatic" the part from unreviewed ones (a reviewed entry can still carry some automatic GO terms).`}
          </p>
          <div className={own.columns}>
            <div>
              <strong>Subcellular location</strong>
              <Bars items={h.stats.locationGroups.map(g => ({ label: g.group, count: g.count, reviewed: g.reviewed }))} total={h.stats.entries} />
            </div>
            <div>
              <strong>Top keywords</strong>
              <Bars items={h.stats.topKeywords.slice(0, 12).map(k => ({ label: k.keyword, count: k.count, reviewed: k.reviewed }))} total={h.stats.entries} />
            </div>
            {[['process', 'GO biological process'], ['function', 'GO molecular function'], ['component', 'GO cellular component']].map(([aspect, title]) => (
              <div key={aspect}>
                <strong>{title}</strong>
                <Bars items={(h.stats.go[aspect] || []).slice(0, 8).map(t => ({ label: t.term, count: t.count, reviewed: t.reviewed }))} total={h.stats.entries} />
              </div>
            ))}
          </div>
        </>
      )}
      {canRemove && (
        <p>
          <button type="button" className={styles.btnGray} onClick={() => onRemove(h)} disabled={removing || h.projectProteins > 0} title={h.projectProteins > 0 ? `${h.projectProteins} protein(s) in projects use it` : 'Remove this release from the library. Features already computed from it are kept.'}>
            Remove this release
          </button>
          {' '}
          <HelpTip tab="library" tipKey="remove_release" anchor="for-staff" />
        </p>
      )}
    </div>
  );
}

function ProteomeCard({ api, upid, canManage, canRun, isoforms, onIsoforms, buttonFor, onDownload, onRemove, forStaff, reloadKey, runs, onRunsChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    // Read again after a download or a removal, with the card kept on screen
    // meanwhile (another proteome gets a card of its own).
    let alive = true;
    setError('');
    api.get(`/alphapulldown/library/card/${upid}`)
      .then(res => { if (alive) setData(res.data); })
      .catch(err => { if (alive) setError(err.response?.data?.error || err.message); });
    return () => { alive = false; };
  }, [api, upid, reloadKey]);

  if (error) return <p className={styles.errorText}>{error}</p>;
  if (!data) return <p className={styles.empty}>Loading the ID card...</p>;
  const { card: c, facets, held } = data;
  const url = c.genomeAssembly ? safeUrl(c.genomeAssembly.url) : '';
  const latestStats = held.find(h => h.stats);
  const existence = latestStats ? latestStats.stats.existence : (facets && facets.existence);
  const scores = latestStats ? latestStats.stats.annotationScore : (facets && facets.annotationScore);
  return (
    <div>
      <h4 className={styles.sectionTitle}>{`${c.organism} - ${c.upid}`} <HelpIcon page="library" anchor="id-card" label="Help on the ID card" /></h4>
      {data.offline && <p className={styles.warningBanner}>{data.offline}</p>}
      <Warnings warnings={data.warnings} />
      <ProteinSetHelp proteome={c} advice={data.advice} />
      <div className={own.columns}>
        <div>
          <strong>Organism</strong>
          <Grid rows={[
            ['Organism', c.organism],
            ['Common name', c.commonName],
            ['Taxon id', c.taxId],
            ['Strain', c.strain],
            ['Proteome', c.upid],
            ['Status', statusText(c)],
            ['Last modified by UniProt', formatDate(c.modified)],
            ['Lineage', lineageText(c)],
            ['About', c.description]
          ]}
          />
        </div>
        <div>
          <strong>Genome</strong>
          <Grid rows={[
            ['Assembly', c.genomeAssembly ? c.genomeAssembly.id : 'not given'],
            ['Assembly level', c.genomeAssembly ? c.genomeAssembly.level : ''],
            ['Assembly source', c.genomeAssembly ? c.genomeAssembly.source : ''],
            ['Assembly link', url ? <a key="u" href={url}>{url}</a> : ''],
            ['Genes', count(c.geneCount)]
          ]}
          />
          {c.components.length > 0 && <ComponentsTable components={c.components} />}
        </div>
        <div>
          <strong>Proteins</strong>
          <Grid rows={[
            ['Proteins', count(c.proteinCount)],
            ['Reviewed (Swiss-Prot)', c.reviewedCount === null || c.reviewedCount === undefined ? '' : `${count(c.reviewedCount)} (${percentText(c.reviewedCount, c.proteinCount)})`],
            ['Unreviewed (TrEMBL)', c.unreviewedCount === null || c.unreviewedCount === undefined ? '' : `${count(c.unreviewedCount)} (${percentText(c.unreviewedCount, c.proteinCount)})`],
            ['Named "Uncharacterized"', uncharacterizedText(latestStats && latestStats.stats, facets, c.proteinCount)],
            ['Isoforms (extra sequences)', count(c.isoformCount)],
            ['BUSCO', c.busco ? `${c.busco.score}% complete: ${count(c.busco.complete)} of ${count(c.busco.total)} (${count(c.busco.single)} single, ${count(c.busco.duplicated)} duplicated), ${count(c.busco.fragmented)} fragmented, ${count(c.busco.missing)} missing; lineage ${c.busco.lineage}` : 'not given'],
            ['CPD', c.cpd ? c.cpd.status : '']
          ]}
          />
        </div>
      </div>
      <div className={own.columns}>
        <div>
          <strong>Protein existence</strong>
          {existence && Object.keys(existence).length > 0
            ? <Bars items={existenceItems(existence)} total={c.proteinCount} />
            : <p className={styles.hint}>UniProt holds no entries to count for this proteome.</p>}
        </div>
        <div>
          <strong>Annotation score</strong>
          <p className={styles.hint}>UniProt&apos;s 1 (little is annotated) to 5 (much is) score of each entry; it is not a measure of correctness.</p>
          {scores && Object.keys(scores).length > 0
            ? <Bars items={scoreItems(scores)} total={c.proteinCount} />
            : <p className={styles.hint}>UniProt holds no entries to count for this proteome.</p>}
        </div>
      </div>
      {!latestStats && <p className={styles.hint}>Location, keyword and GO counts are made when the proteome is downloaded.</p>}

      <h4 className={styles.sectionTitle}>Take it into the library <HelpIcon page="library" anchor="download" label="Help on downloading" /></h4>
      <p className={styles.hint}>
        {'The download keeps all entries and, when there are any, the reviewed ones as a separate file, so you do not have to choose between them now. '}
        {c.reviewedCount === null || c.reviewedCount === undefined ? '' : `This one: ${splitText(c.reviewedCount, c.unreviewedCount)}. `}
        {data.advice && data.advice.text}
      </p>
      <p className={styles.hint}>
        {`The download is about ${formatBytes(data.estimatedBytes)} (an estimate: UniProt does not give the size). `}
        {data.emblFeatures ? 'EMBL has precomputed AlphaPulldown features for this proteome; they are AlphaFold 2 features, not the AlphaFold 3 ones this module will use.' : ''}
      </p>
      <label className={styles.checkboxField}>
        <input type="checkbox" checked={isoforms} onChange={e => onIsoforms(e.target.checked)} />
        <span>Include isoforms (extra alternative sequences of the same genes; by default only the canonical sequence of each gene is taken)</span>
      </label>
      <HelpTip tab="library" tipKey="isoforms" anchor="download" />
      <DownloadButton choice={buttonFor(c.upid)} onClick={() => onDownload(c.upid)} forStaff={forStaff} />
      {held.length > 0 && <p className={styles.hint}>A release the library already holds is kept as it is, never overwritten or downloaded again.</p>}
      {held.map(h => <LocalState canRun={canRun} api={api} runs={runs} onRunsChanged={onRunsChanged} key={h.release} h={h} canRemove={canManage} onRemove={onRemove} removing={false} />)}
    </div>
  );
}

export default ProteomeCard;
