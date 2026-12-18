// A date shown and typed day month year, in core's date box. `value` is ISO,
// or '' while the box is empty, half typed or wrong.
import React from 'react';
import { useCoreApi } from '../utils/pageState';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function DayInput({ id, label, value, onChange, disabled }) {
  const { DateInput } = useCoreApi().ui;
  const iso = ISO_DAY.test(value || '') ? value : '';
  return <DateInput id={id} aria-label={label} value={iso} onChange={next => onChange(next)} disabled={disabled} />;
}

export default DayInput;
