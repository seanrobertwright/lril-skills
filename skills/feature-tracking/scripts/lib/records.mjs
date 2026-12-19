/**
 * Reading run files. Each line of a `.jsonl` run file is one record: a flat JSON object with
 * `v`, `ts`, `seq`, `name`, `props`, `install`, `run`, `app`, `os`, `runtime` and `dev`, and an
 * optional `user`.
 *
 * - A line that is not a valid v1 record is skipped and counted; a blank line is neither.
 * - A JSON object whose `v` is a whole number above the version this analysis knows is set aside
 *   and counted, and none of its other fields are read.
 * - Records are de-duplicated by (`install`, `run`, `seq`), keeping the first read. A later
 *   record with that key and the same content is a duplicate; one with other content is a
 *   conflict.
 */

import fs from 'node:fs';
import path from 'node:path';

import { parseTimestamp } from './dates.mjs';
import { ZipError, createBudget, readZip } from './zip.mjs';

/** The newest record schema version this analysis reads. */
export const KNOWN_VERSION = 1;

/** How many conflicts the inbox result lists; the count covers them all. */
export const MAX_CONFLICT_EXAMPLES = 50;

const RUNTIMES = new Set(['tauri', 'electron', 'web']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Read one line. Returns `{ record }` for a v1 record, with `tsMs` (epoch milliseconds, UTC),
 * `feature` and `event` (the parts of `name` around its first dot) added; `{ newerVersion }` for
 * an object whose `v` is a whole number above KNOWN_VERSION; or null for anything else.
 */
export function parseLine(line) {
  let raw;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isPlainObject(raw)) return null;
  if (Number.isInteger(raw.v) && raw.v > KNOWN_VERSION) return { newerVersion: raw.v };
  if (raw.v !== 1) return null;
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
  return { record: { ...raw, tsMs, feature: raw.name.slice(0, dot), event: raw.name.slice(dot + 1) } };
}

/** JSON with object keys sorted at every depth, so field order never makes two records differ. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function byName(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRunFile(name) {
  return name.toLowerCase().endsWith('.jsonl');
}

function isZip(name) {
  return name.toLowerCase().endsWith('.zip');
}

/**
 * Every `.jsonl` and `.zip` file under `folder`, at any depth, as paths relative to it with `/`
 * separators, in name order folder by folder. Links are not followed.
 */
function inboxFiles(folder, rel = '') {
  const entries = fs.readdirSync(path.join(folder, rel), { withFileTypes: true });
  entries.sort((a, b) => byName(a.name, b.name));
  const out = [];
  for (const entry of entries) {
    const child = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...inboxFiles(folder, child));
    else if (entry.isFile() && (isRunFile(entry.name) || isZip(entry.name))) out.push(child);
  }
  return out;
}

/**
 * Read every `.jsonl` run file under `folder` at any depth, and every one inside each `.zip`
 * export there, in name order. A zip that cannot be read, or that would pass the run's budget of
 * unpacked zip bytes (zip.mjs MAX_RUN_BYTES), is listed in `unreadable` with the reason, none of
 * its records are used, and the rest of the inbox is still read.
 *
 * Returns `{ files, zips, records, skippedLines, newerSchema: { records, versions },
 * duplicates, conflicts: { count, examples }, unreadable: [{ file, reason }] }`, where `files`
 * counts run files read (on disk or in a zip), `records` holds each key's first record, and
 * `examples` lists at most MAX_CONFLICT_EXAMPLES conflicts as `{ install, run, seq, kept, dropped }`.
 */
export function readInbox(folder) {
  const seen = new Map();
  const records = [];
  const newerVersions = new Set();
  const unreadable = [];
  const conflicts = { count: 0, examples: [] };
  let files = 0;
  let zips = 0;
  let skippedLines = 0;
  let newerRecords = 0;
  let duplicates = 0;

  /** Parse a run file's text into `[{ parsed, line, source }]`, one per non-blank line. */
  function parseText(text, source) {
    const out = [];
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() !== '') out.push({ parsed: parseLine(line), line, source });
    }
    return out;
  }

  /** Count one run file's parsed lines and keep each key's first record. */
  function take(lines) {
    files += 1;
    for (const { parsed, line, source } of lines) {
      if (parsed === null) {
        skippedLines += 1;
      } else if (parsed.newerVersion !== undefined) {
        newerRecords += 1;
        newerVersions.add(parsed.newerVersion);
      } else {
        const { record } = parsed;
        const key = JSON.stringify([record.install, record.run, record.seq]);
        const content = canonical(JSON.parse(line));
        const first = seen.get(key);
        if (first === undefined) {
          seen.set(key, { content, source });
          records.push(record);
        } else if (first.content === content) {
          duplicates += 1;
        } else {
          conflicts.count += 1;
          if (conflicts.examples.length < MAX_CONFLICT_EXAMPLES) {
            conflicts.examples.push({ install: record.install, run: record.run, seq: record.seq, kept: first.source, dropped: source });
          }
        }
      }
    }
  }

  const budget = createBudget();
  for (const rel of inboxFiles(folder)) {
    let bytes;
    try {
      bytes = fs.readFileSync(path.join(folder, rel));
    } catch (err) {
      unreadable.push({ file: rel, reason: err.code ?? err.message });
      continue;
    }
    if (isRunFile(rel)) {
      take(parseText(bytes.toString('utf8'), rel));
      continue;
    }
    // A zip's run files are parsed one entry at a time but only taken once the whole archive
    // has read cleanly, so a zip that fails part-way contributes nothing.
    const staged = [];
    try {
      for (const entry of readZip(bytes, isRunFile, budget)) {
        staged.push(parseText(entry.data.toString('utf8'), `${rel}:${entry.name}`));
      }
    } catch (err) {
      if (!(err instanceof ZipError)) throw err;
      unreadable.push({ file: rel, reason: err.message });
      continue;
    }
    zips += 1;
    for (const lines of staged) take(lines);
  }

  return {
    files,
    zips,
    records,
    skippedLines,
    newerSchema: { records: newerRecords, versions: [...newerVersions].sort((a, b) => a - b) },
    duplicates,
    conflicts,
    unreadable,
  };
}
