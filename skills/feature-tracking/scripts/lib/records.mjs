/**
 * Reading run files. Each line of a `.jsonl` run file is one record: a flat JSON object with
 * `v`, `ts`, `seq`, `name`, `props`, `install`, `run`, `app`, `os`, `runtime` and `dev`, and an
 * optional `user`.
 *
 * - A line that is not a valid v1 record is skipped and counted; a blank line is neither.
 * - A JSON object whose `v` is a whole number above the version this analysis knows is set aside
 *   and counted once per distinct content, and none of its other fields are read.
 * - Records are de-duplicated by (`install`, `run`, `seq`), keeping the first read. A later
 *   record with that key and the same content is a duplicate; one with other content is a
 *   conflict.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { MAX_LISTED, addCapped, cappedList } from './capped.mjs';
import { parseTimestamp } from './dates.mjs';
import { MAX_ENTRY_BYTES, MAX_RUN_BYTES, ZipError, createBudget, readZip } from './zip.mjs';

/** The newest record schema version this analysis reads. */
export const KNOWN_VERSION = 1;

export { MAX_LISTED };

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

/** A short, fixed-size fingerprint of a record's content, so `seen` never holds whole lines. */
function fingerprint(raw) {
  return crypto.createHash('sha256').update(canonical(raw)).digest('base64');
}

/**
 * Every `.jsonl` and `.zip` file under `folder`, at any depth, as paths relative to it with `/`
 * separators, in name order folder by folder. Links are not followed. A subfolder that cannot be
 * listed goes to `unreadable` (as `<path>/`) and the walk carries on; the inbox itself must list.
 */
function inboxFiles(folder, unreadable, readDir, rel = '') {
  let entries;
  try {
    entries = readDir(path.join(folder, rel));
  } catch (err) {
    if (rel === '') throw err;
    addCapped(unreadable, { file: `${rel}/`, reason: err.code ?? err.message });
    return [];
  }
  entries.sort((a, b) => byName(a.name, b.name));
  const out = [];
  for (const entry of entries) {
    const child = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...inboxFiles(folder, unreadable, readDir, child));
    else if (entry.isFile() && (isRunFile(entry.name) || isZip(entry.name))) out.push(child);
  }
  return out;
}

/** A file over the size limit or the run's budget: reported, and none of it used. */
class TooLarge extends Error {}

function overBudget(budget) {
  return `would pass this run's budget of run-file bytes (${budget.remaining} left)`;
}

function listDir(dir) {
  return fs.readdirSync(dir, { withFileTypes: true });
}

/**
 * Read every `.jsonl` run file under `folder` at any depth, and every one inside each `.zip`
 * export there, in name order. A subfolder that cannot be listed, a file that cannot be read or
 * is larger than `maxFileBytes`, and a zip that cannot be read, are listed in `unreadable` with
 * the reason; none of their records are used, and the rest of the inbox is still read.
 *
 * One budget of `runBytes` (zip.mjs `MAX_RUN_BYTES`) covers all the run-file text a run reads:
 * each loose `.jsonl` file's bytes and each zip's unpacked run files are charged to it, and a file
 * or zip that would pass what is left is listed in `unreadable` too. Memory therefore stays a
 * bounded multiple of the budget: the text of one file or zip at a time, and the parsed records
 * kept, with a fixed-size fingerprint each, which the analysis needs whole.
 *
 * Newer-schema records are counted once per distinct content, so the same export read twice
 * does not count them twice; their other fields are never read.
 *
 * Returns `{ files, zips, records, skippedLines, newerSchema: { records, versions, moreVersions },
 * duplicates, conflicts: { count, examples }, unreadable: { count, examples } }`, where `files`
 * counts run files read (on disk or in a zip), `records` holds each key's first record,
 * conflict examples are `{ install, run, seq, kept, dropped }`, unreadable examples are
 * `{ file, reason }`, and every list holds at most MAX_LISTED items (`versions` the smallest,
 * with `moreVersions` true when there were others).
 *
 * `options.maxFileBytes`, `options.runBytes` and `options.readDir` exist for tests.
 */
export function readInbox(folder, { maxFileBytes = MAX_ENTRY_BYTES, runBytes = MAX_RUN_BYTES, readDir = listDir } = {}) {
  const seen = new Map();
  const newerSeen = new Set();
  const records = [];
  const newerVersions = new Set();
  let moreVersions = false;
  const unreadable = cappedList();
  const conflicts = cappedList();
  let files = 0;
  let zips = 0;
  let skippedLines = 0;
  let duplicates = 0;

  /** Keep the MAX_LISTED smallest newer versions seen, noting when any other was dropped. */
  function keepSmallest(version) {
    if (newerVersions.has(version)) return;
    if (newerVersions.size < MAX_LISTED) {
      newerVersions.add(version);
      return;
    }
    moreVersions = true;
    const largest = Math.max(...newerVersions);
    if (version < largest) {
      newerVersions.delete(largest);
      newerVersions.add(version);
    }
  }

  /**
   * Parse a run file's text into `[{ parsed, content, source }]`, one per non-blank line, where
   * `content` fingerprints the line's JSON for a record or a newer-schema object.
   */
  function parseText(text, source) {
    const out = [];
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === '') continue;
      const parsed = parseLine(line);
      out.push({ parsed, content: parsed === null ? null : fingerprint(JSON.parse(line)), source });
    }
    return out;
  }

  /** Count one run file's parsed lines and keep each key's first record. */
  function take(lines) {
    files += 1;
    for (const { parsed, content, source } of lines) {
      if (parsed === null) {
        skippedLines += 1;
      } else if (parsed.newerVersion !== undefined) {
        if (newerSeen.has(content)) continue;
        newerSeen.add(content);
        keepSmallest(parsed.newerVersion);
      } else {
        const { record } = parsed;
        const key = JSON.stringify([record.install, record.run, record.seq]);
        const first = seen.get(key);
        if (first === undefined) {
          seen.set(key, { content, source });
          records.push(record);
        } else if (first.content === content) {
          duplicates += 1;
        } else {
          addCapped(conflicts, { install: record.install, run: record.run, seq: record.seq, kept: first.source, dropped: source });
        }
      }
    }
  }

  const budget = createBudget(runBytes);
  for (const rel of inboxFiles(folder, unreadable, readDir)) {
    const file = path.join(folder, rel);
    let lines = null;
    const staged = [];
    try {
      const { size } = fs.statSync(file);
      if (size > maxFileBytes) throw new TooLarge(`larger than ${maxFileBytes} bytes`);
      if (isRunFile(rel) && size > budget.remaining) throw new TooLarge(overBudget(budget));
      const bytes = fs.readFileSync(file);
      if (isRunFile(rel)) {
        // Charged by what was read, in case the file grew after the size check.
        if (bytes.length > budget.remaining) throw new TooLarge(overBudget(budget));
        budget.remaining -= bytes.length;
        lines = parseText(bytes.toString('utf8'), rel);
      } else {
        // A zip's run files are parsed one entry at a time but only taken once the whole
        // archive has read cleanly, so a zip that fails part-way contributes nothing.
        for (const entry of readZip(bytes, isRunFile, budget)) {
          staged.push(parseText(entry.data.toString('utf8'), `${rel}:${entry.name}`));
        }
      }
    } catch (err) {
      if (!(err instanceof ZipError || err instanceof TooLarge) && typeof err.code !== 'string') throw err;
      addCapped(unreadable, { file: rel, reason: err.code ?? err.message });
      continue;
    }
    if (lines !== null) {
      take(lines);
    } else {
      zips += 1;
      for (const entryLines of staged) take(entryLines);
    }
  }

  return {
    files,
    zips,
    records,
    skippedLines,
    newerSchema: {
      records: newerSeen.size,
      versions: [...newerVersions].sort((a, b) => a - b),
      moreVersions,
    },
    duplicates,
    conflicts,
    unreadable,
  };
}
