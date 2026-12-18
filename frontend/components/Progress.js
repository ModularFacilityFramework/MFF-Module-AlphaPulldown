// A progress bar in core's shared look (mff-progress): any child is the fill.
// value of null: nothing to measure yet, so no fill and no value is claimed.
// tone: 'ok', 'warn' or 'danger' colours the fill.
import React from 'react';

function Progress({ value, max = 1, label, tone }) {
  const known = typeof value === 'number' && max > 0;
  const percent = known ? Math.min(100, Math.max(0, (100 * value) / max)) : 0;
  return (
    <div
      className="mff-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={known ? max : undefined}
      aria-valuenow={known ? value : undefined}
    >
      <div className={tone ? `mff-progress-${tone}` : undefined} style={{ width: `${percent}%` }} />
    </div>
  );
}

export default Progress;
