// Every date this module shows is day month year: dd/MM/yyyy, with a time
// dd/MM/yyyy HH:mm. ISO stays in storage and in the API. All screen code
// formats through here, and the formatting is core's own (coreApi.dates,
// handed over by register(); core 0.1.395 on). What is left here is only what
// core does not know: UniProt's own way of writing a release date, and the
// release names and version numbers that go through the same places and must
// stay as written.
// (backend/services/dates.js is the same for text the server writes.)

let core = null;

export function setCoreDates(dates) {
  core = dates;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'];

const two = n => String(n).padStart(2, '0');

// UniProt's release date header (04-November-2026) as ISO. Anything else comes
// back as it was.
function fromUniprot(value) {
  const m = typeof value === 'string' ? /^(\d{1,2})-([A-Za-z]+)-(\d{4})$/.exec(value) : null;
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) + 1 : 0;
  return month > 0 ? `${m[3]}-${two(month)}-${two(m[1])}` : value;
}

// The formatter answers '' for what is not a date. Release names and version
// numbers pass through here too and must stay as written; a year-first date it
// could not read is left out rather than shown that way round.
function orAsWritten(shown, value) {
  if (shown) return shown;
  return /^\d{4}-\d{2}-\d{2}/.test(String(value)) ? '' : String(value);
}

// dd/MM/yyyy. '' for nothing.
export function formatDate(value) {
  if (value === null || value === undefined || value === '') return '';
  return orAsWritten(core.formatDate(fromUniprot(value)), value);
}

// dd/MM/yyyy HH:mm. A value that has no time is shown as its day alone.
export function formatDateTime(value) {
  if (value === null || value === undefined || value === '') return '';
  return orAsWritten(core.formatDateTime(fromUniprot(value)), value);
}
