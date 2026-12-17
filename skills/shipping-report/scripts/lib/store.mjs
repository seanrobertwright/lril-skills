/**
 * The JSONL store in the data folder: one merged PR per line in `prs.jsonl`, keyed by `id`
 * (`owner/repo#number`). Saving merges by id, so a PR fetched again replaces its old line.
 */

import fs from 'node:fs';
import path from 'node:path';

export const PRS_FILE = 'prs.jsonl';

export function readPrs(dir) {
  const file = path.join(dir, PRS_FILE);
  if (!fs.existsSync(file)) return [];
  const prs = [];
  fs.readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      if (line.trim() === '') return;
      try {
        prs.push(JSON.parse(line));
      } catch (err) {
        throw new Error(`${file} line ${i + 1} is not valid JSON (${err.message})`);
      }
    });
  return prs;
}

/** Merge `prs` into the store by id and write it back. Returns the full stored list. */
export function savePrs(dir, prs) {
  const byId = new Map(readPrs(dir).map((pr) => [pr.id, pr]));
  for (const pr of prs) byId.set(pr.id, pr);
  const all = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, PRS_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, all.map((pr) => JSON.stringify(pr)).join('\n') + (all.length ? '\n' : ''));
  fs.renameSync(tmp, file);
  return all;
}
