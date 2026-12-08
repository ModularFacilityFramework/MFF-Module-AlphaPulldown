// The filters of the Candidates tab. Every change goes into the definition,
// which the server applies; each block shows what is left after it.
import React from 'react';
import shared from '../../styles/SequencesTab.module.css';
import styles from '../../styles/CandidatesTab.module.css';
import Section, { stepText } from './Section';
import TermPicker from './TermPicker';
import ProteinPicker from './ProteinPicker';
import { FUNCTION_FIELDS } from '../../utils/candidates';
import { count } from '../../utils/libraryFormat';
import { HelpTip } from '../../utils/help';

const NO_ANNOTATION = 'This proteome has no annotation: only gene neighbourhood, same operon, pasted ids and hand picks work.';
const MAX_ID_FILE = 1024 * 1024;

function toggle(list, value, on) {
  return on ? [...list.filter(x => x !== value), value] : list.filter(x => x !== value);
}

// info: what the proteome offers. result: the last evaluation (may be null).
// change(key, patch) updates one part of the definition; set(patch) the top.
function CandidateFilters({ api, base, definition: d, change, set, info, result, locationChoices, open, onToggle, termQuery, onTermQuery, onProblem }) {
  const step = key => (result ? result.steps.find(s => s.key === key) : null);
  const summary = (key, on) => (on ? stepText(step(key)) : '');
  const section = id => ({ id, open: !!open[id], onToggle: () => onToggle(id) });
  const placed = info.anchors.some(a => a.placed) || (d.anchors || []).length > 0;
  const noNeighbours = !info.hasGenome ? 'Genes have no positions for this proteome, so this cannot be used.'
    : !placed ? "None of the bait's proteins is placed on this genome: choose the bait gene above."
      : '';
  const noAnnotation = info.hasAnnotation ? '' : NO_ANNOTATION;
  const picked = result ? result.rows.map(r => r.accession) : [];

  function readIdFile(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_ID_FILE) {
      onProblem('That file is larger than 1 MB: it should only hold the ids.');
      return;
    }
    const reader = new window.FileReader();
    reader.onload = () => change('ids', { text: `${d.ids.text ? `${d.ids.text.replace(/\n$/, '')}\n` : ''}${reader.result}`.slice(0, 200000) });
    reader.readAsText(file);
  }

  return (
    <div>
      <Section {...section('neighbourhood')} title="Gene neighbourhood" anchor="neighbourhood" disabled={noNeighbours}
        on={d.neighbourhood.on} onSwitch={on => change('neighbourhood', { on })} summary={summary('neighbourhood', d.neighbourhood.on && !noNeighbours)}>
        <div className={styles.row}>
          <label><input type="radio" name="nb-mode" checked={d.neighbourhood.mode === 'genes'} onChange={() => change('neighbourhood', { mode: 'genes', on: true })} /> within</label>
          <input className={shared.inputNarrow} type="number" min="1" max="500" aria-label="Number of genes" value={d.neighbourhood.genes} onChange={e => change('neighbourhood', { genes: e.target.value, mode: 'genes', on: true })} />
          <span>genes of the bait gene</span>
        </div>
        <div className={styles.row}>
          <label><input type="radio" name="nb-mode" checked={d.neighbourhood.mode === 'kb'} onChange={() => change('neighbourhood', { mode: 'kb', on: true })} /> within</label>
          <input className={shared.inputNarrow} type="number" min="0.1" max="5000" step="0.1" aria-label="Distance in kb" value={d.neighbourhood.kb} onChange={e => change('neighbourhood', { kb: e.target.value, mode: 'kb', on: true })} />
          <span>kb of the bait gene</span>
        </div>
        <div className={styles.row}>
          <label><input type="checkbox" checked={d.neighbourhood.sameStrandOnly} onChange={e => change('neighbourhood', { sameStrandOnly: e.target.checked })} /> same strand as the bait gene only</label>
        </div>
      </Section>

      <Section {...section('operon')} title="Same operon (predicted)" anchor="operon" disabled={noNeighbours}
        on={d.operon.on} onSwitch={on => change('operon', { on })} summary={summary('operon', d.operon.on && !noNeighbours)}>
        <div className={styles.row}>
          <label>
            <HelpTip tab="baits" tipKey="operon_gap" anchor="operon">Longest gap between neighbouring genes</HelpTip>
            <input className={shared.inputNarrow} type="number" min="0" max="2000" aria-label="Longest gap in bases" value={d.operon.maxGap} onChange={e => change('operon', { maxGap: e.target.value, on: true })} /> bases
          </label>
        </div>
        <p className={shared.muted}>Predicted from the genome alone: an unbroken run of genes on the bait gene&apos;s strand, each close to the next. It is not an experimental result.</p>
      </Section>

      <Section {...section('function')} title="Function, keywords, GO and families" anchor="function" disabled={noAnnotation}
        on={d.function.on} onSwitch={on => change('function', { on })} summary={summary('function', d.function.on && !noAnnotation)}>
        <div className={styles.row}>
          <input className={shared.inputWide} aria-label="Words to look for" placeholder="Words, separated by commas" value={d.function.text} onChange={e => change('function', { text: e.target.value, on: true })} />
          <span className={shared.muted}>A protein matching any of them, or any ticked term, passes.</span>
        </div>
        <div className={styles.row}>
          <span>Look in:</span>
          {FUNCTION_FIELDS.map(([key, label]) => (
            <label key={key}><input type="checkbox" checked={d.function.fields.includes(key)} onChange={e => change('function', { fields: toggle(d.function.fields, key, e.target.checked) })} /> {label}</label>
          ))}
        </div>
        <TermPicker api={api} base={base} query={termQuery} onQuery={onTermQuery} terms={d.function.terms} onChange={terms => change('function', { terms, on: terms.length > 0 || !!d.function.text })} />
      </Section>

      <Section {...section('location')} title="Subcellular location" anchor="location" disabled={noAnnotation}
        on={d.location.on} onSwitch={on => change('location', { on })} summary={summary('location', d.location.on && !noAnnotation)}>
        <div className={styles.checks}>
          {locationChoices.map(choice => (
            <label key={choice.key}>
              <input type="checkbox" checked={d.location.categories.includes(choice.key)} onChange={e => {
                const categories = toggle(d.location.categories, choice.key, e.target.checked);
                change('location', { categories, on: categories.length > 0 });
              }} /> {choice.label}
            </label>
          ))}
        </div>
        {d.location.categories.includes('tm') && (
          <div className={styles.row}>
            <label>At least <input className={shared.inputNarrow} type="number" min="1" max="100" aria-label="Fewest transmembrane helices" value={d.location.minTm} onChange={e => change('location', { minTm: e.target.value })} /> transmembrane helices</label>
          </div>
        )}
        <p className={shared.muted}>A protein in any ticked place passes. Transmembrane helices and signal peptides are mostly predictions.</p>
      </Section>

      <Section {...section('text')} title="Name or gene; reviewed only" anchor="name"
        on={d.text.on || d.reviewedOnly} summary={stepText(step('reviewed') || step('text'))}>
        <div className={styles.row}>
          <input className={shared.inputWide} aria-label="Name or gene" placeholder="Name or gene, several separated by commas" value={d.text.query} disabled={!info.hasAnnotation}
            onChange={e => change('text', { query: e.target.value, on: !!e.target.value.trim() })} />
          {!info.hasAnnotation && <span className={shared.muted}>This proteome has no names or genes to search.</span>}
        </div>
        <div className={styles.row}>
          <label><input type="checkbox" checked={d.reviewedOnly} onChange={e => set({ reviewedOnly: e.target.checked })} /> reviewed entries only</label>
          <HelpTip tab="baits" tipKey="reviewed_only" anchor="name" />
        </div>
      </Section>

      {(info.replicons || []).length > 1 && (
        <Section {...section('chromosome')} title="Chromosome or plasmid" anchor="chromosome"
          on={d.chromosome.on} onSwitch={on => change('chromosome', { on })} summary={summary('chromosome', d.chromosome.on)}>
          <p className={shared.muted}>
            <HelpTip tab="baits" tipKey="chromosome" anchor="chromosome">Tick one or more</HelpTip>
            {': only proteins encoded on them stay. The number is how many proteins the other filters leave on each.'}
          </p>
          {info.replicons.map(r => {
            const live = result && result.chromosomes ? result.chromosomes.list.find(c => c.id === r.id) : null;
            return (
              <div key={r.id} className={styles.row}>
                <label>
                  <input type="checkbox" checked={d.chromosome.ids.includes(r.id)}
                    onChange={e => change('chromosome', { ids: toggle(d.chromosome.ids, r.id, e.target.checked), on: true })} />
                  {` ${r.id}`}
                </label>
                <span className={shared.muted}>{`${count(r.length)} bp${r.circular ? ', circular' : ''} · ${count(r.genes)} genes${live ? ` · ${count(live.candidates)} of the proteins now` : ''}`}</span>
              </div>
            );
          })}
          {result && result.chromosomes && result.chromosomes.unplaced > 0 && (
            <div className={styles.row}>
              <label>
                <input type="checkbox" checked={d.chromosome.ids.includes('unplaced')} onChange={e => change('chromosome', { ids: toggle(d.chromosome.ids, 'unplaced', e.target.checked), on: true })} />
                {' Not placed on the genome'}
              </label>
              <span className={shared.muted}>{`${count(result.chromosomes.unplaced)} of the proteins now`}</span>
            </div>
          )}
        </Section>
      )}

      <Section {...section('ids')} title="Pasted or uploaded ids" anchor="ids" on={!!d.ids.text.trim()}
        summary={result && result.ids.total ? `${count(result.ids.matched)} of ${count(result.ids.total)} ids matched` : ''}>
        <textarea className={styles.idsBox} aria-label="Ids" placeholder="UniProt accessions, gene names or locus tags" value={d.ids.text} onChange={e => change('ids', { text: e.target.value.slice(0, 200000) })} />
        <div className={styles.row}>
          <label>Upload a file of ids <input type="file" accept=".txt,.csv,.tsv,.fasta,.fa,.list" onChange={readIdFile} /></label>
        </div>
        <div className={styles.row}>
          <label><input type="radio" name="ids-mode" checked={d.ids.mode === 'add'} onChange={() => change('ids', { mode: 'add' })} /> add them to the list</label>
          <label><input type="radio" name="ids-mode" checked={d.ids.mode === 'keep'} onChange={() => change('ids', { mode: 'keep' })} /> keep only these from the filtered ones</label>
        </div>
        {result && result.ids.unmatched.length > 0 && (
          <div className={shared.warningBanner} data-unmatched>
            {`Not found in this proteome (${count(result.ids.unmatched.length)}): ${result.ids.unmatched.slice(0, 200).join(', ')}${result.ids.unmatched.length > 200 ? ', …' : ''}`}
          </div>
        )}
      </Section>

      <Section {...section('hand')} title="Add by hand" anchor="hand" on={d.added.length > 0} summary={d.added.length ? `${count(d.added.length)} added` : ''}>
        <ProteinPicker api={api} base={base} label="Find a protein to add" buttonText="Add" chosen={picked}
          onPick={accession => set({ added: [...d.added, accession], removed: d.removed.filter(a => a !== accession) })} />
        {d.added.length > 0 && <button type="button" className={shared.btnGray} onClick={() => set({ added: [] })}>Take out all hand additions</button>}
      </Section>

      <div className={styles.row}>
        <label className={shared.muted}><input type="checkbox" checked={d.includeBait} onChange={e => set({ includeBait: e.target.checked })} /> also allow the bait&apos;s own proteins in the list</label>
      </div>
    </div>
  );
}

export default CandidateFilters;
