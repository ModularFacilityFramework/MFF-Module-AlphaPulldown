// The results of a screen as one graph (core's BarStrips): the pairs from left
// to right in the table's order (best first unless the user sorts otherwise),
// one strip of bars per ticked score, each with its own scale (they are not
// comparable numbers). Pointing at a pair lights it in every strip; clicking
// opens the result.
import React from 'react';
import { usePageState, useCoreApi } from '../../utils/pageState';
import { judgeValue } from '../../utils/screenPatterns';

const DEFAULT_TICKS = ['interface', 'ipsae', 'pdockq2', 'pae'];

const fromScores = key => s => (typeof s[key] === 'number' ? s[key] : null);
// by the whole column name
const fromJudge = names => s => judgeValue(s.judge, names);

// max: the top of the scale; grows to hold a larger value
export const PLOT_SCORES = [
  { key: 'interface', label: 'Interface ipTM', pick: fromScores('interfaceIptmBest'), max: 1, digits: 2 },
  { key: 'ipsae', label: 'ipSAE', pick: fromJudge(['interface_ipsae', 'ipsae']), max: 1, digits: 2 },
  { key: 'pdockq2', label: 'pDockQ2', pick: fromJudge(['interface_pdockq2', 'pdockq2']), max: 1, digits: 2 },
  { key: 'pae', label: 'Interface PAE min (Å, lower is better)', pick: fromScores('interfacePaeMinBest'), max: 32, digits: 1 },
  { key: 'iptm', label: 'ipTM', pick: fromScores('iptm'), max: 1, digits: 2 },
  { key: 'ptm', label: 'pTM', pick: fromScores('ptm'), max: 1, digits: 2 },
  { key: 'ranking', label: 'Ranking score', pick: fromScores('rankingScore'), max: 1, digits: 2 },
  { key: 'metascore', label: 'AlphaJudge meta score', pick: fromJudge(['interface_meta_score']), max: 1, digits: 2 },
  { key: 'lis', label: 'LIS', pick: fromJudge(['interface_lis']), max: 1, digits: 2 },
  { key: 'ilis', label: 'iLIS', pick: fromJudge(['interface_ilis']), max: 1, digits: 2 },
  { key: 'pdockq', label: 'pDockQ', pick: fromJudge(['pdockq/mpdockq']), max: 1, digits: 2 },
  { key: 'avgpae', label: 'Interface PAE mean (Å, lower is better)', pick: fromJudge(['average_interface_pae']), max: 32, digits: 1 },
  { key: 'plddt', label: 'Interface pLDDT', pick: fromJudge(['interface_average_plddt']), max: 100, digits: 1 },
  { key: 'interfaceMean', label: 'Interface ipTM (mean of the chain pairs)', pick: fromScores('interfaceIptmMean'), max: 1, digits: 2 },
  { key: 'disordered', label: 'Fraction disordered', pick: fromScores('fractionDisordered'), max: 1, digits: 2 }
];

export const pairName = f => (f.control ? `${f.control} only` : f.candidate || f.spec);

const isKeys = v => Array.isArray(v) && v.every(k => typeof k === 'string');

const STRIP_HEIGHT = 86;

function ResultsPlot({ folds, openOrd, onOpen }) {
  const { BarStrips } = useCoreApi();
  const [ticked, setTicked] = usePageState('screen:plot-scores', DEFAULT_TICKS, isKeys);

  const scored = folds.filter(f => f.scores);
  // only the scores some result has can be ticked
  const offered = PLOT_SCORES.filter(score => scored.some(f => score.pick(f.scores) !== null));
  const shown = offered.filter(score => ticked.includes(score.key));
  const toggle = key => setTicked(ticked.includes(key) ? ticked.filter(k => k !== key) : [...ticked, key]);
  const items = scored.map(f => ({ key: f.ord, name: pairName(f) }));
  const strips = shown.map(score => {
    const values = scored.map(f => score.pick(f.scores));
    return { key: score.key, label: score.label, values, max: Math.max(score.max, ...values.map(v => v || 0)), digits: score.digits };
  });

  return (
    <div>
      <div className="mff-toolbar" data-plot-scores>
        <span>Show on the graph</span>
        {offered.map(score => (
          <label key={score.key} className="mff-check">
            <input type="checkbox" checked={ticked.includes(score.key)} onChange={() => toggle(score.key)} /><span>{score.label}</span>
          </label>
        ))}
      </div>
      {scored.length === 0 && <p className="mff-muted">No finished result to plot yet.</p>}
      {scored.length > 0 && shown.length === 0 && <p className="mff-muted">Tick a score to draw it.</p>}
      {scored.length > 0 && shown.length > 0 && (
        <BarStrips items={items} strips={strips} selected={openOrd} onOpen={onOpen} stripHeight={STRIP_HEIGHT} label="Scores of the results, best first" />
      )}
    </div>
  );
}

export default ResultsPlot;
