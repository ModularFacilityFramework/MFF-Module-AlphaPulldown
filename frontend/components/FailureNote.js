// Why something that ended badly did, in plain words, for the details of a run,
// a batch or a job: what happened, what the program said last, the exit code,
// where it ran and when. `failure` is what the server's failureReason gives:
// { state, reason, exitCode, slurmReason, node, by, endedAt }.
import React from 'react';
import { formatDateTime } from '../utils/dates';
import { hoursMinutes, slurmWord } from '../utils/featureRuns';
import { shortFailure } from '../utils/failure';

function FailureNote({ failure, what = 'It', stage = '' }) {
  if (!failure) return null;
  const head = shortFailure(failure);
  return (
    <div className="mff-error" role="alert" data-failure>
      <strong>{`${what} did not finish: ${slurmWord(failure.state)}.`}</strong>
      {stage && <div>{`It stopped at: ${stage}.`}</div>}
      {failure.reason && <div>{'The log ends with: '}<span className="mff-mono">{failure.reason}</span></div>}
      {!failure.reason && <div>{'There is no complaint in the log (see the log below).'}</div>}
      {failure.outOfMemoryStep && <div>A step of the job ran out of memory.</div>}
      <div className="mff-muted">
        {[
          failure.exitCode ? `exit code ${failure.exitCode}` : '',
          failure.slurmReason && failure.slurmReason !== 'None' ? `Slurm says: ${failure.slurmReason}` : '',
          failure.by ? `cancelled by ${failure.by}` : '',
          failure.node ? `on ${failure.node}` : '',
          failure.endedAt ? `ended ${formatDateTime(failure.endedAt)}` : '',
          failure.elapsedSeconds ? `after ${hoursMinutes(failure.elapsedSeconds)}` : ''
        ].filter(Boolean).join(' · ') || head}
      </div>
    </div>
  );
}

export default FailureNote;
