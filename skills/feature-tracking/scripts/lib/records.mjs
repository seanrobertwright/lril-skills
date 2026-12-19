/**
 * Reading run files. Each line of a `.jsonl` run file is one v1 record: a flat JSON object with
 * `v`, `ts`, `seq`, `name`, `props`, `install`, `run`, `app`, `os`, `runtime` and `dev`, and an
 * optional `user`. A line that is not a valid v1 record is skipped and counted; a blank line is
 * neither.
 */

import fs from 'node:fs';
import path from 'node:path';

import { parseTimestamp } from './dates.mjs';

const RUNTIMES = new Set(['tauri', 'electron', 'web']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Parse one line as a v1 record. Returns the record with `tsMs` (epoch milliseconds, UTC),
 * `feature` and `event` (the parts of `name` around its first dot) added, or null.
 */
export function parseRecord(line) {
  let raw;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isPlainObject(raw) || raw.v !== 1) return null;
  const tsMs = parseTimestamp(raw.ts);
  if (tsMs === null) return null;
  if (!Number.isInteger(raw.seq) || raw.seq < 0) return null;
  if (typeof raw.name !== 'string') return null;
  const dot = raw.name.indexOf('.');
  if (dot <= 0 || dot === raw.name.length - 1) return null;
  if (!isPlainObject(raw.props)) return null;
  if (!isNonEmptyString(raw.install) || !isNonEmptyString(raw.run)) return null;
  if (typeof raw.app !== 'string' || typeof raw.os !== 'string') return null;
  if (!RUNTIMES.has(raw.runtime) || typeof raw.dev !== 'boolean') return null;
  if (raw.user !== undefined && raw.user !== null && typeof raw.user !== 'string') return null;
  return { ...raw, tsMs, feature: raw.name.slice(0, dot), event: raw.name.slice(dot + 1) };
}

/**
 * Read every `.jsonl` file directly in `folder`, in name order. Returns
 * `{ files, records, skippedLines }`.
 */
export function readInbox(folder) {
  const names = fs
    .readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl'))
    .map((entry) => entry.name)
    .sort();
  const records = [];
  let skippedLines = 0;
  for (const name of names) {
    const text = fs.readFileSync(path.join(folder, name), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === '') continue;
      const rec = parseRecord(line);
      if (rec === null) skippedLines += 1;
      else records.push(rec);
    }
  }
  return { files: names.length, records, skippedLines };
}
