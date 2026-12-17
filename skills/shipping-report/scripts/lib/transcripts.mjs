/**
 * The transcript readers over Claude Code session files (`<projects>/<folder>/<session>.jsonl`).
 *
 * readArchonTranscripts: the sessions that ran in an Archon worktree, with the git branches they
 * were on, to infer channels.
 *
 *   [{ file, cwd, branches }]   // branches in first-seen order, no repeats
 *
 * Claude Code keeps one folder per working directory, so the reader looks at one session per
 * folder to learn its `cwd` and skips the whole folder unless that is an Archon worktree path.
 * Session files can be large, so only the first HEAD_BYTES of each are read; the cwd and branch
 * are written on every entry, and a worktree's branch is fixed when Archon creates it.
 *
 * readTranscriptActivity: every session with the times of its interactive entries, to measure
 * hands-on hours.
 *
 *   [{ file, cwd, timestamps }]   // timestamps oldest first, as written in the file
 *
 * An interactive entry is a `user` or `assistant` entry that is not on a sidechain (a subagent)
 * and was not written through the SDK (`entrypoint` starting `sdk`, as Archon runs and `claude -p`
 * are). Entries with no `entrypoint`, from older Claude Code versions, count as interactive.
 * Timestamps the date helper cannot parse are left out. Every session is returned, Archon
 * worktrees included: the analyzer decides which count. Session files are read whole, in chunks,
 * because hands-on time needs every entry.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { archonWorktreeRepo } from './archon.mjs';
import { parseTimestamp } from './dates.mjs';

export const HEAD_BYTES = 256 * 1024;

/** The Claude Code projects folder: `$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects`. */
export function projectsDir(env = process.env) {
  const configDir = env.CLAUDE_CONFIG_DIR;
  return path.join(configDir && configDir.trim() !== '' ? configDir : path.join(os.homedir(), '.claude'), 'projects');
}

/** The parsed entries in the first HEAD_BYTES of a session file. Unreadable lines are skipped. */
function headEntries(file) {
  const buffer = Buffer.alloc(HEAD_BYTES);
  let bytes = 0;
  const fd = fs.openSync(file, 'r');
  try {
    bytes = fs.readSync(fd, buffer, 0, HEAD_BYTES, 0);
  } finally {
    fs.closeSync(fd);
  }
  const lines = buffer.subarray(0, bytes).toString('utf8').split('\n');
  if (bytes === HEAD_BYTES) lines.pop(); // the last line may be cut off
  const entries = [];
  for (const line of lines) {
    if (line.trim() === '') continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object') entries.push(entry);
    } catch {
      // Not a JSON line; skip it.
    }
  }
  return entries;
}

function readSession(file) {
  const entries = headEntries(file);
  const cwd = entries.find((e) => typeof e.cwd === 'string' && e.cwd !== '')?.cwd ?? null;
  const branches = [];
  for (const e of entries) {
    if (typeof e.gitBranch === 'string' && e.gitBranch !== '' && !branches.includes(e.gitBranch)) branches.push(e.gitBranch);
  }
  return { file, cwd, branches };
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
    throw err;
  }
}

/**
 * The session files under `projects`, one sorted list of `.jsonl` paths per project folder.
 * A missing folder gives none.
 */
function* sessionFolders(projects) {
  for (const folder of listDir(projects)) {
    if (!folder.isDirectory()) continue;
    const dir = path.join(projects, folder.name);
    yield listDir(dir)
      .filter((f) => f.isFile() && f.name.endsWith('.jsonl'))
      .map((f) => path.join(dir, f.name))
      .sort();
  }
}

/** Sessions under `projects` that ran in an Archon worktree. A missing folder gives none. */
export function readArchonTranscripts(projects = projectsDir()) {
  const found = [];
  for (const files of sessionFolders(projects)) {
    // Unknown until the first session with a cwd says whether this folder is an Archon worktree.
    let folderIsArchonWorktree = null;
    for (const file of files) {
      const session = readSession(file);
      if (session.cwd === null) continue;
      if (folderIsArchonWorktree === null) folderIsArchonWorktree = archonWorktreeRepo(session.cwd) !== null;
      if (!folderIsArchonWorktree) break;
      found.push(session);
    }
  }
  return found;
}

const CHUNK_BYTES = 1024 * 1024;

/** Call `onLine` with each line of `file`, reading it in chunks so large sessions fit in memory. */
function eachLine(file, onLine) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK_BYTES);
    let rest = Buffer.alloc(0);
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, CHUNK_BYTES, null)) > 0) {
      let data = Buffer.concat([rest, buffer.subarray(0, bytes)]);
      let start = 0;
      let nl;
      while ((nl = data.indexOf(10, start)) !== -1) {
        onLine(data.toString('utf8', start, nl));
        start = nl + 1;
      }
      rest = Buffer.from(data.subarray(start));
      data = null;
    }
    if (rest.length) onLine(rest.toString('utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

const INTERACTIVE_TYPES = new Set(['user', 'assistant']);

function isInteractive(entry) {
  if (!INTERACTIVE_TYPES.has(entry.type) || entry.isSidechain === true) return false;
  return !(typeof entry.entrypoint === 'string' && entry.entrypoint.startsWith('sdk'));
}

function readActivity(file) {
  let cwd = null;
  const times = [];
  eachLine(file, (line) => {
    // Only entries carry a timestamp; skip the rest without parsing them.
    if (!line.includes('"timestamp"')) return;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (!entry || typeof entry !== 'object') return;
    if (cwd === null && typeof entry.cwd === 'string' && entry.cwd !== '') cwd = entry.cwd;
    if (!isInteractive(entry)) return;
    const ms = parseTimestamp(entry.timestamp);
    if (ms !== null) times.push({ ms, at: entry.timestamp });
  });
  times.sort((a, b) => a.ms - b.ms);
  return { file, cwd, timestamps: times.map((t) => t.at) };
}

/** Every session under `projects` with its interactive timestamps. A missing folder gives none. */
export function readTranscriptActivity(projects = projectsDir()) {
  const found = [];
  for (const files of sessionFolders(projects)) {
    for (const file of files) found.push(readActivity(file));
  }
  return found;
}
