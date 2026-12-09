// Lists that merge rows of different tables (targets, feature runs, co-folding
// runs) are put in date order here, by the real date and never by the text
// of it: newest first, the larger id first when two share a second.
// The date may be a Date, ISO text ("2026-12-09T14:59:00.000Z"), the database's
// "2026-12-09 14:59:00" or milliseconds; one that cannot be read goes last.
function timeOf(value) {
  if (value === null || value === undefined || value === '') return null;
  const t = value instanceof Date ? value.getTime() : (typeof value === 'number' ? value : Date.parse(String(value).replace(' ', 'T')));
  return Number.isFinite(t) ? t : null;
}

function newestFirst(items, dateOf = item => item.createdAt, idOf = item => Number(item.id) || 0) {
  return items.slice().sort((a, b) => {
    const ta = timeOf(dateOf(a));
    const tb = timeOf(dateOf(b));
    if (ta !== tb) {
      if (ta === null) return 1;
      if (tb === null) return -1;
      return tb - ta;
    }
    return idOf(b) - idOf(a);
  });
}

module.exports = { newestFirst, timeOf };
