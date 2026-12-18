// Dates in text the server writes for people (the methods paragraphs) are day
// month year, dd/MM/yyyy, formatted by core (coreApi.dates, handed over by
// register(); core 0.1.395 on). What is left here is only what core does not
// know: UniProt's own way of writing a release date, and the release names and
// version numbers that go through the same places and must stay as written.
// Records, files read by programs and the API keep ISO. frontend/utils/dates.js
// is the same for the screen.
let core = null;

function setCoreDates(dates) {
  core = dates;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'];

const two = n => String(n).padStart(2, '0');

// UniProt's release date header (04-November-2026) as ISO.
function fromUniprot(value) {
  const m = typeof value === 'string' ? /^(\d{1,2})-([A-Za-z]+)-(\d{4})$/.exec(value) : null;
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) + 1 : 0;
  return month > 0 ? `${m[3]}-${two(month)}-${two(m[1])}` : value;
}

// '' for nothing. Core answers '' for what is not a date: release names and
// version numbers stay as written, and a year-first date core could not read
// is left out rather than shown that way round.
function formatDate(value) {
  if (value === null || value === undefined || value === '') return '';
  const shown = core.formatDate(fromUniprot(value));
  if (shown) return shown;
  return /^\d{4}-\d{2}-\d{2}/.test(String(value)) ? '' : String(value);
}

// dd/MM/yyyy HH:mm, '' for what is not a moment.
function formatDateTime(value) {
  if (value === null || value === undefined || value === '') return '';
  return core.formatDateTime(value);
}

// Today's calendar day here, as ISO yyyy-mm-dd, for storage and the API.
function today(now = new Date()) {
  return core.toIsoDate(now);
}

module.exports = { setCoreDates, formatDate, formatDateTime, today, fromUniprot };
