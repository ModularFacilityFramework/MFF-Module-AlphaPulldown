// Every date this module shows is day month year: dd/MM/yyyy, with a time
// dd/MM/yyyy HH:mm. ISO stays in storage and in the API. All screen code
// formats through here, and the formatting is core's own (coreApi.dates,
// handed over by register(); core 0.1.395 on). This file only passes values
// on: what core reads as a date is shown as core formats it; text that is not a
// date (a release name such as 2026_04, a version) is shown as written.
// (backend/services/dates.js is the same for text the server writes.)

let core = null;

export function setCoreDates(dates) {
  core = dates;
}

// Core answers '' for what it does not read as a date: that is shown as
// written, except a year-first date, which is never shown that way round.
function orAsWritten(shown, value) {
  if (shown) return shown;
  return /^\d{4}-\d{2}-\d{2}/.test(String(value)) ? '' : String(value);
}

// dd/MM/yyyy. '' for nothing.
export function formatDate(value) {
  if (value === null || value === undefined || value === '') return '';
  return orAsWritten(core.formatDate(value), value);
}

// dd/MM/yyyy HH:mm. A value that has no time is shown as its day alone.
export function formatDateTime(value) {
  if (value === null || value === undefined || value === '') return '';
  return orAsWritten(core.formatDateTime(value), value);
}
