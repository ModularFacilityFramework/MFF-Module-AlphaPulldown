// Dates in text the server writes for people (the methods paragraphs) are day
// month year, dd/MM/yyyy, and every date is read and formatted by core
// (coreApi.dates, handed over by register(); core 0.1.395 on). This file only
// passes values on: what core reads as a date is shown as core formats it; text
// that is not a date (a release name such as 2026_04, a version) is shown as
// written. Records, files read by programs and the API keep ISO.
// frontend/utils/dates.js is the same for the screen.
let core = null;

function setCoreDates(dates) {
  core = dates;
}

const isEmpty = value => value === null || value === undefined || value === '';

// '' for nothing. Core answers '' for what it does not read as a date: that is
// shown as written, except a year-first date, which is never shown that way round.
function formatDate(value) {
  if (isEmpty(value)) return '';
  const shown = core.formatDate(value);
  if (shown) return shown;
  return /^\d{4}-\d{2}-\d{2}/.test(String(value)) ? '' : String(value);
}

// dd/MM/yyyy HH:mm, '' for what is not a moment.
function formatDateTime(value) {
  if (isEmpty(value)) return '';
  return core.formatDateTime(value);
}

// Today's calendar day here, as ISO yyyy-mm-dd, for storage and the API.
function today(now = new Date()) {
  return core.toIsoDate(now);
}

// A date as ISO yyyy-mm-dd for storage: ISO stays, anything core reads
// (UniProt's 04-November-2026 too) becomes ISO, anything else is ''.
function toIso(value) {
  if (isEmpty(value)) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
  return core.parseDisplayDate(String(value)) || '';
}

module.exports = { setCoreDates, formatDate, formatDateTime, today, toIso };
