// The ID card of one proteome: everything UniProt says in general about it,
// what the library holds of it and where, and the text for a methods section.
// Opened from the suggested list, a search result or the library table.
import React, { useEffect, useState } from 'react';
import { formatDate, formatDateTime } from '../utils/dates';
import { formatBytes, count, percentText, releaseText, safeUrl } from '../utils/libraryFormat';
import FeatureSets from './FeatureSets';
import styles from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';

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

function LocalState({ h, canRemove, onRemove, removing }) {
  const reviewed = h.files.find(f => f.subset === 'reviewed');
  return (
    <div className={own.cardPanel}>
      <h4 className={styles.sectionTitle}>{`In the library: release ${releaseText(h.release)}${h.releaseDate ? `, ${formatDate(h.releaseDate)}` : ''}`}</h4>
      <Grid rows={[
        ['Folder', <span key="p" className={styles.mono}>{h.path}</span>],
        ['Size on disk', formatBytes(h.bytesOnDisk)],
        ['Downloaded', formatDateTime(h.downloadedAt)],
        ['Source', h.source],
        ['Layout', h.legacy ? 'older layout (one folder per subset, no ID card data)' : ''],
        ['Projects using it', h.projectProteins > 0 ? `${count(h.projectProteins)} protein(s)` : 'none']
      ]}
      />
      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead><tr><th>File</th><th className={styles.numeric}>Entries</th><th className={styles.numeric}>Size</th><th>SHA-256</th></tr></thead>
          <tbody>
            {h.files.map(f => (
              <tr key={f.id}>
                <td>{f.subset === 'reviewed' ? 'Reviewed (Swiss-Prot) only' : 'All entries'}</td>
                <td className={styles.numeric}>{count(f.entries)}</td>
                <td className={styles.numeric}>{formatBytes(f.bytes)}</td>
                <td className={styles.mono}>{f.sha256}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!reviewed && !h.legacy && <p className={styles.hint}>This release has no reviewed (Swiss-Prot) entries, so there is no reviewed-only file.</p>}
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
          <div className={own.columns}>
            <div>
              <strong>Subcellular location</strong>
              <Bars items={h.stats.locationGroups.map(g => ({ label: g.group, count: g.count }))} total={h.stats.entries} />
            </div>
            <div>
              <strong>Top keywords</strong>
              <Bars items={h.stats.topKeywords.slice(0, 12).map(k => ({ label: k.keyword, count: k.count }))} total={h.stats.entries} />
            </div>
            {[['process', 'GO biological process'], ['function', 'GO molecular function'], ['component', 'GO cellular component']].map(([aspect, title]) => (
              <div key={aspect}>
                <strong>{title}</strong>
                <Bars items={(h.stats.go[aspect] || []).slice(0, 8).map(t => ({ label: t.term, count: t.count }))} total={h.stats.entries} />
              </div>
            ))}
          </div>
        </>
      )}
      {canRemove && (
        <p>
          <button type="button" className={styles.btnGray} onClick={() => onRemove(h)} disabled={removing || h.projectProteins > 0} title={h.projectProteins > 0 ? `${h.projectProteins} protein(s) in projects use it` : 'Remove this release from the library'}>
            Remove this release
          </button>
        </p>
      )}
    </div>
  );
}

function ProteomeCard({ api, upid, canManage, isoforms, onIsoforms, onDownload, onRemove, forAnyProject, reloadKey }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setData(null);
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
    <div className={own.cardPanel}>
      <h4 className={styles.sectionTitle}>{`${c.organism} - ${c.upid}`}</h4>
      {data.offline && <p className={styles.warningBanner}>{data.offline}</p>}
      <Warnings warnings={data.warnings} />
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
            ['Assembly link', url ? <a key="u" href={url} target="_blank" rel="noopener noreferrer">{url}</a> : ''],
            ['Genes', count(c.geneCount)]
          ]}
          />
          {c.components.length > 0 && (
            <div className={styles.tableWrapper}>
              <table className={styles.table}>
                <thead><tr><th>Component</th><th>Description</th><th className={styles.numeric}>Proteins</th></tr></thead>
                <tbody>
                  {c.components.map(k => <tr key={`${k.name}${k.description}`}><td>{k.name}</td><td>{k.description}</td><td className={styles.numeric}>{count(k.proteinCount)}</td></tr>)}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div>
          <strong>Proteins</strong>
          <Grid rows={[
            ['Proteins', count(c.proteinCount)],
            ['Reviewed (Swiss-Prot)', c.reviewedCount === null ? '' : `${count(c.reviewedCount)} (${percentText(c.reviewedCount, c.proteinCount)})`],
            ['Unreviewed (TrEMBL)', count(c.unreviewedCount)],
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
          {scores && Object.keys(scores).length > 0
            ? <Bars items={scoreItems(scores)} total={c.proteinCount} />
            : <p className={styles.hint}>UniProt holds no entries to count for this proteome.</p>}
        </div>
      </div>
      {!latestStats && <p className={styles.hint}>Location, keyword and GO counts are made when the proteome is downloaded.</p>}

      <h4 className={styles.sectionTitle}>Take it into the library</h4>
      <p className={styles.hint}>
        {`The download is about ${formatBytes(data.estimatedBytes)} (an estimate: UniProt does not give the size). `}
        {data.emblFeatures ? 'EMBL has precomputed AlphaPulldown features for this proteome; they are AlphaFold 2 features, not the AlphaFold 3 input built here.' : ''}
      </p>
      <label className={styles.checkboxField}>
        <input type="checkbox" checked={isoforms} onChange={e => onIsoforms(e.target.checked)} />
        <span>Include isoforms (extra alternative sequences of the same genes; by default only the canonical sequence of each gene is taken)</span>
      </label>
      {forAnyProject(
        <button type="button" className={styles.btnGreen} onClick={() => onDownload(c.upid)}>
          {held.length > 0 ? 'Download the current release' : 'Download'}
        </button>
      )}
      {held.length > 0 && <p className={styles.hint}>A release the library already holds is kept as it is, never overwritten or downloaded again.</p>}
      {held.map(h => <LocalState key={h.release} h={h} canRemove={canManage} onRemove={onRemove} removing={false} />)}
    </div>
  );
}

export default ProteomeCard;
