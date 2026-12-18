// What the tests need of core, in place of core: its role checks and its date
// formatter (coreApi.isStaff, coreApi.isAdministrator, coreApi.dates), as the
// core API document describes them. Loaded before every test file
// (npm test: node --test --require), and handed to the module the way
// register() hands it core.
const STAFF = ['developer', 'administrator', 'facility_manager', 'facility_staff'];
const ADMINISTRATORS = ['developer', 'administrator'];

const held = user => [...((user && user.roles) || []), ...(user && user.role ? [user.role] : [])];
const isStaff = user => held(user).some(role => STAFF.includes(role));
const isAdministrator = user => held(user).some(role => ADMINISTRATORS.includes(role));

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const two = n => String(n).padStart(2, '0');

// { y, m, d, hh, mm } of a value, or null when it is not a date. hh is null
// for a day with no time. ISO with a zone is a moment (shown in local time);
// ISO without a zone is shown as written.
function read(value) {
  if (value instanceof Date || typeof value === 'number') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate(), hh: date.getHours(), mm: date.getMinutes() };
  }
  if (typeof value !== 'string') return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(value);
  if (iso) {
    if (iso[4] === undefined) return { y: Number(iso[1]), m: Number(iso[2]), d: Number(iso[3]), hh: null, mm: null };
    if (iso[6]) return read(new Date(value));
    return { y: Number(iso[1]), m: Number(iso[2]), d: Number(iso[3]), hh: Number(iso[4]), mm: Number(iso[5]) };
  }
  const names = /^(\d{1,2})[- ]([A-Za-z]+)[- ](\d{4})$/.exec(value.trim());
  const month = names ? MONTHS.indexOf(names[2].toLowerCase()) + 1 : 0;
  if (month > 0) return { y: Number(names[3]), m: month, d: Number(names[1]), hh: null, mm: null };
  const day = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim());
  return day ? { y: Number(day[3]), m: Number(day[2]), d: Number(day[1]), hh: null, mm: null } : null;
}

const dates = {
  formatDate(value, empty = '') {
    const p = read(value);
    return p ? `${two(p.d)}/${two(p.m)}/${p.y}` : empty;
  },
  formatDateTime(value, empty = '') {
    const p = read(value);
    if (!p) return empty;
    return `${two(p.d)}/${two(p.m)}/${p.y}${p.hh === null ? '' : ` ${two(p.hh)}:${two(p.mm)}`}`;
  },
  parseDisplayDate(text) {
    const p = read(String(text));
    return p && p.hh === null ? `${p.y}-${two(p.m)}-${two(p.d)}` : null;
  },
  toIsoDate(value) {
    const p = read(value);
    return p ? `${p.y}-${two(p.m)}-${two(p.d)}` : '';
  }
};

const core = { isStaff, isAdministrator, dates };

require('../roles').useCore(core);
require('../dates').setCoreDates(dates);

module.exports = core;
