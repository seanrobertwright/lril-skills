/**
 * The JSONL store in the data folder. Each source keeps its records in its own file, one record
 * per line, keyed by `id`: merged PRs in `prs.jsonl`, keyed `owner/repo#number`, and revert
 * commits in `revert-commits.jsonl` and direct pushes in `direct-pushes.jsonl`, both keyed
 * `owner/repo@sha`. Saving merges by id, so a record fetched again replaces its old line.
 *
 * `cursors.json` holds one cursor per source, recording how far that source has been read, so a
 * later run fetches only what is new.
 *
 * Every write goes to a temporary file that is then renamed over the real one, so a run killed
 * mid-write leaves the previous file whole. A temporary file left behind by such a run is
 * removed by the next write to the same file.
 */

import fs from 'node:fs';
import path from 'node:path';

export const PRS_FILE = 'prs.jsonl';
export const REVERT_COMMITS_FILE = 'revert-commits.jsonl';
export const PUSHES_FILE = 'direct-pushes.jsonl';
export const CURSORS_FILE = 'cursors.json';

/** Write `text` to `dir/name` through a temporary file and a rename. */
function writeAtomic(dir, name, text) {
  fs.mkdirSync(dir, { recursive: true });
  const prefix = `${name}.`;
  for (const entry of fs.readdirSync(dir)) {
    if (entry.startsWith(prefix) && entry.endsWith('.tmp')) fs.rmSync(path.join(dir, entry), { force: true });
  }
  const file = path.join(dir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

export function readRecords(dir, name) {
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) return [];
  const records = [];
  fs.readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      if (line.trim() === '') return;
      try {
        records.push(JSON.parse(line));
      } catch (err) {
        throw new Error(`${file} line ${i + 1} is not valid JSON (${err.message})`);
      }
    });
  return records;
}

/** Merge `records` into `dir/name` by id and write it back. Returns the full stored list. */
export function saveRecords(dir, name, records) {
  const byId = new Map(readRecords(dir, name).map((r) => [r.id, r]));
  for (const r of records) byId.set(r.id, r);
  const all = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  writeAtomic(dir, name, all.map((r) => JSON.stringify(r)).join('\n') + (all.length ? '\n' : ''));
  return all;
}

/** Merge `prs` into the store by id and write it back. Returns the full stored list. */
export function savePrs(dir, prs) {
  return saveRecords(dir, PRS_FILE, prs);
}

export function readRevertCommits(dir) {
  return readRecords(dir, REVERT_COMMITS_FILE);
}

/** Merge revert `commits` into the store by id and write it back. Returns the full stored list. */
export function saveRevertCommits(dir, commits) {
  return saveRecords(dir, REVERT_COMMITS_FILE, commits);
}

export function readPrs(dir) {
  return readRecords(dir, PRS_FILE);
}

/** Every source's cursor, as `{ [source]: cursor }`. */
export function readCursors(dir) {
  const file = path.join(dir, CURSORS_FILE);
  if (!fs.existsSync(file)) return {};
  try {
    const cursors = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cursors && typeof cursors === 'object' && !Array.isArray(cursors)) return cursors;
  } catch {
    // Fall through: an unreadable cursor file only costs a full re-read.
  }
  return {};
}

export function saveCursor(dir, source, cursor) {
  writeAtomic(dir, CURSORS_FILE, `${JSON.stringify({ ...readCursors(dir), [source]: cursor }, null, 2)}\n`);
}
