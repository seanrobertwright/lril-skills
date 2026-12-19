/**
 * App versions. A record's `app` is compared with a feature's `added` by its leading
 * `major.minor.patch` numbers; anything after them (such as `-beta.1`) is ignored, and a value
 * without them never qualifies.
 */

const LEADING_RE = /^(\d+)\.(\d+)\.(\d+)/;
const cache = new Map();

/** The leading `[major, minor, patch]` of `value`, or null. */
export function parseVersion(value) {
  if (typeof value !== 'string') return null;
  if (!cache.has(value)) {
    const match = LEADING_RE.exec(value);
    cache.set(value, match ? match.slice(1).map(Number) : null);
  }
  return cache.get(value);
}

/** True when `version` is at or above `minimum`. False when either does not parse. */
export function atLeast(version, minimum) {
  const a = parseVersion(version);
  const b = parseVersion(minimum);
  if (a === null || b === null) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}
