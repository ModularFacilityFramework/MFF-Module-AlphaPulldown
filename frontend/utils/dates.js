// Every date this module shows is day month year: dd/MM/yyyy, with a time
// dd/MM/yyyy HH:mm. ISO text stays in storage and in the API; it is turned
// into this only where a person reads it. All screen code formats through
// here, so core's shared formatter can replace these in one place.
// (backend/services/dates.js does the same for text the server writes;
// backend/services/dates.test.js holds the two to the same answers.)

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'];

const two = n => String(n).padStart(2, '0');

// A calendar day with no time: no time zone may move it to another day.
function dayParts(text) {
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (m) return [Number(m[3]), Number(m[2]), Number(m[1])];
  // UniProt's release date header, for example 04-November-2026
  m = /^(\d{1,2})-([A-Za-z]+)-(\d{4})$/.exec(text);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2].toLowerCase()) + 1;
  return month > 0 ? [Number(m[1]), month, Number(m[3])] : null;
}

// A moment: a Date, a timestamp, or ISO text with a time. Any other text is
// not a date (a release name, a version number) and gives null.
function moment(value) {
  const known = value instanceof Date || typeof value === 'number' || /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(String(value));
  if (!known) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const dayText = (d, m, y) => `${two(d)}/${two(m)}/${y}`;

// dd/MM/yyyy. '' for nothing; text that is not a date comes back as it was.
export function formatDate(value) {
  if (value === null || value === undefined || value === '') return '';
  const parts = typeof value === 'string' ? dayParts(value) : null;
  if (parts) return dayText(...parts);
  const date = moment(value);
  return date ? dayText(date.getDate(), date.getMonth() + 1, date.getFullYear()) : String(value);
}

// dd/MM/yyyy HH:mm. A value that has no time is shown as its day alone.
export function formatDateTime(value) {
  if (value === null || value === undefined || value === '') return '';
  const date = moment(value);
  return date ? `${formatDate(date)} ${two(date.getHours())}:${two(date.getMinutes())}` : formatDate(value);
}

// What a person typed as dd/MM/yyyy, as ISO yyyy-mm-dd; null when it is not
// a whole, real date.
export function typedDateToIso(text) {
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(String(text));
  if (!m) return null;
  const [d, month, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, month - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== d) return null;
  return `${y}-${two(month)}-${two(d)}`;
}
