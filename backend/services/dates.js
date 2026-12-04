// Dates in text the server writes for people (the methods paragraphs) are day
// month year, dd/MM/yyyy, formatted by core (coreApi.dates, handed over by
// register()). On a core older than 0.1.247, which has none, the small
// stand-in below gives the same answers. Records, files read by programs and
// the API keep ISO. frontend/utils/dates.js is the same for the screen;
// dates.test.js holds the two to the same answers.
let core = null;

function setCoreDates(dates) {
  core = dates && typeof dates.formatDate === 'function' ? dates : null;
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

function ownFormatDate(value) {
  if (typeof value === 'string') {
    // A calendar day with no time: no time zone may move it to another day.
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (day) return `${day[3]}/${day[2]}/${day[1]}`;
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)) return '';
  } else if (!(value instanceof Date) && typeof value !== 'number') {
    return '';
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : `${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()}`;
}

// '' for nothing. The formatter answers '' for what is not a date: release
// names and version numbers stay as written, and a year-first date it could
// not read is left out rather than shown that way round.
function formatDate(value) {
  if (value === null || value === undefined || value === '') return '';
  const shown = core ? core.formatDate(fromUniprot(value)) : ownFormatDate(fromUniprot(value));
  if (shown) return shown;
  return /^\d{4}-\d{2}-\d{2}/.test(String(value)) ? '' : String(value);
}

// dd/MM/yyyy HH:mm, '' for what is not a moment.
function formatDateTime(value) {
  if (value === null || value === undefined || value === '') return '';
  if (core && typeof core.formatDateTime === 'function') return core.formatDateTime(value);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : `${ownFormatDate(date)} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

// Today's calendar day here, as ISO yyyy-mm-dd, for storage and the API.
function today(now = new Date()) {
  if (core && typeof core.toIsoDate === 'function') return core.toIsoDate(now);
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

module.exports = { setCoreDates, formatDate, formatDateTime, today, fromUniprot };
