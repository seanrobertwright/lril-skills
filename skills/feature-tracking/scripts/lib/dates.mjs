/**
 * The one date helper for feature-tracking. Every timestamp parse and every timestamp written
 * goes through here; no other module calls `new Date(string)` or `Date.parse`.
 *
 * Timestamps are ISO 8601. A timestamp with a zone or offset is converted to UTC; one with no
 * zone is read as UTC, never as process-local time. Anything before 1970-01-01T00:00Z is refused:
 * nothing this tool reads predates it, and `Date.UTC` would move years 0 to 99 into the 1900s.
 * A timestamp is judged by its instant, after its offset; a written year before MIN_YEAR - 1
 * cannot reach the floor with any offset, so it is refused first, before `Date.UTC` sees it.
 */

/** The earliest year a day or timestamp may have; the floor is the start of this year, UTC. */
export const MIN_YEAR = 1970;
const MIN_MS = Date.UTC(MIN_YEAR, 0, 1);

const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})?$/;

function daysInMonth(year, month) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

/** Parse an ISO 8601 timestamp at or after the floor as UTC. Returns epoch milliseconds, or null for anything else. */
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
  if (year < MIN_YEAR - 1) return null;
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
  const result = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMin * 60_000;
  return result < MIN_MS ? null : result;
}

/** Epoch milliseconds as an ISO 8601 UTC timestamp with milliseconds, such as `2026-12-18T14:03:22.418Z`. */
export function isoTimestamp(ms) {
  return new Date(ms).toISOString();
}

/** Epoch milliseconds as a file-name-safe UTC stamp, such as `20261218-140322-418Z`. */
export function fileStamp(ms) {
  const iso = isoTimestamp(ms);
  return `${iso.slice(0, 10).replaceAll('-', '')}-${iso.slice(11, 19).replaceAll(':', '')}-${iso.slice(20, 23)}Z`;
}

/** A UTC timestamp for people to read, such as `2026-12-18 14:03 UTC`. */
export function readableUtc(ms) {
  const iso = isoTimestamp(ms);
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export const DAY_MS = 86_400_000;
export const WEEK_MS = 7 * DAY_MS;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Check a calendar date `YYYY-MM-DD`: `{ ms, problem: null }` with the start of that UTC day, or
 * `{ ms: null, problem }` where problem is `too-early` (before MIN_YEAR) or `malformed`.
 */
export function checkDay(value) {
  const match = typeof value === 'string' ? DAY_RE.exec(value) : null;
  if (!match) return { ms: null, problem: 'malformed' };
  const [year, month, day] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return { ms: null, problem: 'malformed' };
  if (year < MIN_YEAR) return { ms: null, problem: 'too-early' };
  return { ms: Date.UTC(year, month - 1, day), problem: null };
}

/** Parse a calendar date `YYYY-MM-DD`, in MIN_YEAR or later, as the start of that UTC day. Returns epoch milliseconds, or null. */
export function parseDay(value) {
  return checkDay(value).ms;
}

/** The start (00:00 UTC) of the UTC day holding `ms`. */
export function utcDayStart(ms) {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** The start (Monday 00:00 UTC) of the ISO week holding `ms`. Doubles as the week's key. */
export function isoWeekStart(ms) {
  const day = utcDayStart(ms);
  const sinceMonday = (new Date(day).getUTCDay() + 6) % 7;
  return day - sinceMonday * DAY_MS;
}

/** Epoch milliseconds as its UTC calendar date, such as `2026-12-18`. */
export function isoDay(ms) {
  return isoTimestamp(ms).slice(0, 10);
}

/**
 * The trailing window of `weeks` ISO weeks that ends with the UTC day `untilDayMs`: from the
 * Monday that starts the first week up to, but not including, the day after `untilDayMs`.
 * Returns `{ fromMs, toMs }`, `toMs` exclusive.
 */
export function trailingWeeks(untilDayMs, weeks) {
  const lastDay = utcDayStart(untilDayMs);
  return { fromMs: isoWeekStart(lastDay) - (weeks - 1) * WEEK_MS, toMs: lastDay + DAY_MS };
}
