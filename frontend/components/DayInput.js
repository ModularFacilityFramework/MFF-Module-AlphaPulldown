// A date shown and typed day month year, in core's date box. `value` is ISO,
// or '' while the box is empty, half typed or wrong. On a core without that box
// a text box does the same (never the browser's own date box: that follows the
// browser's language).
import React, { useState } from 'react';
import { useCoreApi } from '../utils/pageState';
import { formatDate, typedDateToIso } from '../utils/dates';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function DayInput({ id, label, value, onChange, disabled }) {
  const core = useCoreApi();
  const CoreDateInput = core && core.ui ? core.ui.DateInput : null;
  const [typed, setTyped] = useState(null); // the text while the text box is in use
  const iso = ISO_DAY.test(value || '') ? value : '';
  if (CoreDateInput) return <CoreDateInput id={id} aria-label={label} value={iso} onChange={next => onChange(next)} disabled={disabled} />;
  return (
    <input
      id={id}
      type="text"
      aria-label={label}
      value={typed !== null ? typed : (iso ? formatDate(iso) : value ?? '')}
      placeholder="DD/MM/YYYY"
      disabled={disabled}
      onChange={e => {
        setTyped(e.target.value);
        onChange(typedDateToIso(e.target.value) || e.target.value);
      }}
      onBlur={() => setTyped(null)}
    />
  );
}

export default DayInput;
