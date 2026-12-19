/**
 * The v1 record format, as a checker the template tests share. It mirrors the spec's
 * "Record format v1": one flat JSON object per line with the required fields `v`, `ts`, `seq`,
 * `name`, `props`, `install`, `run`, `app`, `os`, `runtime` and `dev`, and the optional `user`.
 */

const REQUIRED = ['v', 'ts', 'seq', 'name', 'props', 'install', 'run', 'app', 'os', 'runtime', 'dev'];
const OPTIONAL = ['user'];
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const NAME_RE = /^[^.\s]+\.[^\s]+$/;
const RUNTIMES = new Set(['tauri', 'electron', 'web']);

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/** Why `record` is not a v1 record, or null when it is one. */
export function v1Problem(record) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return 'not an object';
  for (const key of REQUIRED) {
    if (!Object.hasOwn(record, key)) return `missing ${key}`;
  }
  for (const key of Object.keys(record)) {
    if (!REQUIRED.includes(key) && !OPTIONAL.includes(key)) return `unexpected field ${key}`;
  }
  if (record.v !== 1) return 'v is not 1';
  if (typeof record.ts !== 'string' || !TS_RE.test(record.ts)) return 'ts is not ISO 8601 UTC with milliseconds';
  if (!Number.isInteger(record.seq) || record.seq < 1) return 'seq is not a positive integer';
  if (typeof record.name !== 'string' || !NAME_RE.test(record.name)) return 'name is not <feature>.<event>';
  const props = record.props;
  if (props === null || typeof props !== 'object' || Array.isArray(props)) return 'props is not an object';
  for (const [key, value] of Object.entries(props)) {
    const flat = typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
    if (!flat) return `prop ${key} is not a string, number or boolean`;
  }
  for (const key of ['install', 'run', 'app', 'os']) {
    if (!nonEmptyString(record[key])) return `${key} is not a non-empty string`;
  }
  if (!RUNTIMES.has(record.runtime)) return 'runtime is not tauri, electron or web';
  if (typeof record.dev !== 'boolean') return 'dev is not a boolean';
  if (Object.hasOwn(record, 'user') && !nonEmptyString(record.user)) return 'user is not a non-empty string';
  return null;
}

export function isV1Record(record) {
  return v1Problem(record) === null;
}
