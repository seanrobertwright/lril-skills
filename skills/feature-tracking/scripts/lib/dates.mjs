/**
 * The one date helper for feature-tracking. Every timestamp parse and every timestamp written
 * goes through here; no other module calls `new Date(string)` or `Date.parse`.
 *
 * Timestamps are ISO 8601. A timestamp with a zone or offset is converted to UTC; one with no
 * zone is read as UTC, never as process-local time.
 */

const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})?$/;

function daysInMonth(year, month) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

/** Parse an ISO 8601 timestamp as UTC. Returns epoch milliseconds, or null for anything else. */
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
