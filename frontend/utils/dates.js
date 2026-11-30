// Every date this module shows is day month year: dd/MM/yyyy, with a time
// dd/MM/yyyy HH:mm. ISO stays in storage and in the API. All screen code
// formats through here, and the formatting is core's own (coreApi.dates,
// handed over by register()). On a core older than 0.1.247, which has none,
// the small stand-in below gives the same answers.
// (backend/services/dates.js is the same for text the server writes;
// backend/services/dates.test.js holds the two to the same answers.)

let core = null;

export function setCoreDates(dates) {
  core = dates && typeof dates.formatDate === 'function' ? dates : null;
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

// ---- The stand-in for an older core -------------------------------------

const dayText = (d, m, y) => `${two(d)}/${two(m)}/${y}`;

// A moment: a Date, a timestamp, or ISO text with a time.
function moment(value) {
  const known = value instanceof Date || typeof value === 'number' || /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(String(value));
  if (!known) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const ownDates = {
  formatDate(value) {
    // A calendar day with no time: no time zone may move it to another day.
    const day = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
    if (day) return dayText(day[3], day[2], day[1]);
    const date = moment(value);
    return date ? dayText(date.getDate(), date.getMonth() + 1, date.getFullYear()) : '';
  },
  formatDateTime(value) {
    const date = moment(value);
    return date ? `${ownDates.formatDate(date)} ${two(date.getHours())}:${two(date.getMinutes())}` : ownDates.formatDate(value);
  }
};

// ---- What the screens use -----------------------------------------------

function show(format, value) {
  if (value === null || value === undefined || value === '') return '';
  return orAsWritten((core || ownDates)[format](fromUniprot(value)), value);
}

// dd/MM/yyyy. '' for nothing.
export function formatDate(value) {
  return show('formatDate', value);
}

// dd/MM/yyyy HH:mm. A value that has no time is shown as its day alone.
export function formatDateTime(value) {
  return show('formatDateTime', value);
}

// For the date box on an older core (core's own date box reads typing itself):
// what a person typed as dd/MM/yyyy, as ISO yyyy-mm-dd; null when it is not a
// whole, real date.
export function typedDateToIso(text) {
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(String(text));
  if (!m) return null;
  const [d, month, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, month - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== d) return null;
  return `${y}-${two(month)}-${two(d)}`;
}
