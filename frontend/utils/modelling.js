// What the Modelling tab shows: the engines ABCFold can run and how a state
// of a job reads.
export const ENGINES = [
  { key: 'alphafold3', label: 'AlphaFold 3' },
  { key: 'boltz', label: 'Boltz' },
  { key: 'chai1', label: 'Chai-1' },
  { key: 'openfold3', label: 'OpenFold 3' },
  { key: 'protenix', label: 'Protenix' }
];

export const engineLabel = key => (ENGINES.find(e => e.key === key) || { label: key }).label;

// The engine's numbers of one job ({ engine, iptm, interfaceIptm, ... }): ABCFold may add a version to the name.
export function engineOf(job, key) {
  return (job.engines || []).find(e => e.engine === key || String(e.engine).startsWith(key)) || null;
}

export function jobStateText(job) {
  if (job.state === 'UNSENT') return 'Waiting to be sent';
  if (job.state === 'SUBMITTING') return 'Sending';
  if (job.state === 'SUBMIT_FAILED') return 'Not sent';
  const word = String(job.state || '').split(/[\s+]/)[0].toUpperCase();
  const names = { PENDING: 'Waiting in the queue', QUEUED: 'Waiting in the queue', RUNNING: 'Running', COMPLETED: 'Done', FAILED: 'Failed', CANCELLED: 'Cancelled', TIMEOUT: 'Out of time', OUT_OF_MEMORY: 'Out of memory', NODE_FAIL: 'Failed' };
  return names[word] || job.state;
}

// What a flag of the Summary says.
export const FLAG_TEXT = {
  outside_genome: 'Outside the genome',
  not_modelled: 'Not modelled yet',
  engines_disagree: 'Engines disagree with the screen',
  clash: 'Clash'
};
