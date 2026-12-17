/**
 * The one date helper for shipping-report. Every date parse, every "today" and every week
 * bucket goes through here; no other module calls `new Date(string)` or `Date.parse`.
 *
 * - Timestamps (GitHub's `2026-03-04T12:00:00Z`) are parsed as UTC. A timestamp with no zone
 *   is also read as UTC, never as process-local time.
 * - Calendar dates are `YYYY-MM-DD` strings and must be real dates.
 * - Weeks are ISO 8601 weeks (Monday start) of the wall-clock date in a named IANA time zone,
 *   written `YYYY-Www`.
 */

const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})?$/;
const WEEK_RE = /^(\d{4})-W(\d{2})$/;

function daysInMonth(year, month) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

function pad(n, width = 2) {
  return String(n).padStart(width, '0');
}

/** Parse a `YYYY-MM-DD` calendar date. Returns `{ year, month, day }` or null. */
export function parseDate(value) {
  const match = typeof value === 'string' ? DATE_RE.exec(value) : null;
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

export function isDate(value) {
  return parseDate(value) !== null;
}

/** Parse an ISO 8601 timestamp as UTC. Returns epoch milliseconds or null. */
export function parseTimestamp(value) {
  const match = typeof value === 'string' ? TIMESTAMP_RE.exec(value) : null;
  if (!match) return null;
  const [, y, mo, d, h, mi, s = '0', frac = '0', zone = 'Z'] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const ms = Number(frac.slice(0, 3).padEnd(3, '0'));
  let offsetMin = 0;
  if (zone !== 'Z') {
    const sign = zone[0] === '-' ? -1 : 1;
    const [oh, om] = zone.slice(1).split(':').map(Number);
    if (oh > 23 || om > 59) return null;
    offsetMin = sign * (oh * 60 + om);
  }
  return Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMin * 60_000;
}

/** True when `zone` is an IANA time zone this runtime knows. */
export function isTimeZone(zone) {
  if (typeof zone !== 'string' || zone.trim() === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The system's time zone, used only to seed a new config. */
export function systemTimeZone() {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

const formatters = new Map();

/** The wall-clock calendar date (`YYYY-MM-DD`) of an instant in a time zone. */
export function dateInZone(ms, timeZone) {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formatters.set(timeZone, fmt);
  }
  const parts = Object.fromEntries(fmt.formatToParts(ms).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Days since 1970-01-01 for a calendar date, independent of any zone. */
function dayNumber({ year, month, day }) {
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

function fromDayNumber(n) {
  const d = new Date(n * DAY_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Add whole days to a `YYYY-MM-DD` date. */
export function addDays(date, days) {
  const parsed = parseDate(date);
  if (!parsed) throw new RangeError(`not a date: ${date}`);
  return fromDayNumber(dayNumber(parsed) + days);
}

/** ISO week key (`YYYY-Www`) of a calendar date. */
export function isoWeekOfDate(date) {
  const parsed = parseDate(date);
  if (!parsed) throw new RangeError(`not a date: ${date}`);
  const n = dayNumber(parsed);
  const weekday = ((new Date(n * DAY_MS).getUTCDay() + 6) % 7) + 1; // Monday 1 .. Sunday 7
  const thursday = n + (4 - weekday);
  const isoYear = new Date(thursday * DAY_MS).getUTCFullYear();
  const jan1 = Date.UTC(isoYear, 0, 1) / DAY_MS;
  const week = Math.floor((thursday - jan1) / 7) + 1;
  return `${isoYear}-W${pad(week)}`;
}

/** ISO week key of an instant, using its wall-clock date in `timeZone`. */
export function isoWeek(ms, timeZone) {
  return isoWeekOfDate(dateInZone(ms, timeZone));
}

/** The Monday (`YYYY-MM-DD`) that starts an ISO week. */
export function weekStart(weekKey) {
  const match = WEEK_RE.exec(weekKey);
  if (!match) throw new RangeError(`not a week: ${weekKey}`);
  const [year, week] = match.slice(1).map(Number);
  const jan4 = dayNumber({ year, month: 1, day: 4 });
  const jan4Weekday = ((new Date(jan4 * DAY_MS).getUTCDay() + 6) % 7) + 1;
  return fromDayNumber(jan4 - (jan4Weekday - 1) + (week - 1) * 7);
}

/** Every ISO week key from `fromKey` to `toKey`, inclusive, in order. */
export function weekRange(fromKey, toKey) {
  const weeks = [];
  let monday = weekStart(fromKey);
  const last = weekStart(toKey);
  while (monday <= last) {
    weeks.push(isoWeekOfDate(monday));
    monday = addDays(monday, 7);
  }
  return weeks;
}

/**
 * Calendar months from `from` to `to` (both `YYYY-MM-DD`, inclusive), as date ranges. The first
 * range starts at `from` and the last ends at `to`, so the ranges cover exactly the span.
 */
export function monthRanges(from, to) {
  const start = parseDate(from);
  const end = parseDate(to);
  if (!start || !end) throw new RangeError(`not a date range: ${from}..${to}`);
  const ranges = [];
  let { year, month } = start;
  while (year < end.year || (year === end.year && month <= end.month)) {
    const first = `${year}-${pad(month)}-01`;
    const last = `${year}-${pad(month)}-${pad(daysInMonth(year, month))}`;
    ranges.push({ from: first < from ? from : first, to: last > to ? to : last });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return ranges;
}

/** Split a date range into two halves, for a search that returns too many results. */
export function splitRange({ from, to }) {
  const a = dayNumber(parseDate(from));
  const b = dayNumber(parseDate(to));
  if (a >= b) return null;
  const mid = Math.floor((a + b) / 2);
  return [
    { from, to: fromDayNumber(mid) },
    { from: fromDayNumber(mid + 1), to },
  ];
}

/** Today's date in `timeZone`. `nowMs` is injectable for tests. */
export function today(timeZone, nowMs = Date.now()) {
  return dateInZone(nowMs, timeZone);
}

/** Hours between two instants given in epoch milliseconds. */
export function hoursBetween(startMs, endMs) {
  return (endMs - startMs) / 3_600_000;
}

/** A timestamp for file names and report headers, in UTC: `2026-12-17T09-30-00Z`. */
export function fileStamp(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}-${pad(d.getUTCMinutes())}-${pad(d.getUTCSeconds())}Z`
  );
}
