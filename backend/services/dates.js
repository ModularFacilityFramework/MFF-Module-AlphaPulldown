// Dates in text the server writes for people (the methods paragraphs): day
// month year, dd/MM/yyyy. Records, files read by programs and the API keep
// ISO. frontend/utils/dates.js does the same on screen; dates.test.js holds
// the two to the same answers.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'];

const two = n => String(n).padStart(2, '0');
const dayText = (d, m, y) => `${two(d)}/${two(m)}/${y}`;

// '' for nothing; text that is not a date (a release name, a version number)
// comes back as it was.
function formatDate(value) {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') {
    // A calendar day with no time: no time zone may move it to another day.
    let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (m) return dayText(m[3], m[2], m[1]);
    // UniProt's release date header, for example 04-November-2026
    m = /^(\d{1,2})-([A-Za-z]+)-(\d{4})$/.exec(value);
    const month = m ? MONTHS.indexOf(m[2].toLowerCase()) + 1 : 0;
    if (month > 0) return dayText(m[1], month, m[3]);
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)) return value;
  } else if (!(value instanceof Date) && typeof value !== 'number') {
    return String(value);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : dayText(date.getDate(), date.getMonth() + 1, date.getFullYear());
}

module.exports = { formatDate };
