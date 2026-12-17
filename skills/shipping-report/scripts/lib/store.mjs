/**
 * The JSONL store in the data folder: one merged PR per line in `prs.jsonl`, keyed by `id`
 * (`owner/repo#number`), and one revert commit per line in `revert-commits.jsonl`, keyed by `id`
 * (`owner/repo@sha`). Saving merges by id, so a record fetched again replaces its old line.
 */

import fs from 'node:fs';
import path from 'node:path';

export const PRS_FILE = 'prs.jsonl';
export const REVERT_COMMITS_FILE = 'revert-commits.jsonl';

function readRecords(dir, name) {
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

/** Merge `records` into the file by id and write it back. Returns the full stored list. */
function saveRecords(dir, name, records) {
  const byId = new Map(readRecords(dir, name).map((r) => [r.id, r]));
  for (const r of records) byId.set(r.id, r);
  const all = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, all.map((r) => JSON.stringify(r)).join('\n') + (all.length ? '\n' : ''));
  fs.renameSync(tmp, file);
  return all;
}

export function readPrs(dir) {
  return readRecords(dir, PRS_FILE);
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
