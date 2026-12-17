/**
 * The transcript reader: Claude Code session files (`<projects>/<folder>/<session>.jsonl`) that
 * ran in an Archon worktree, with the git branches they were on.
 *
 *   [{ file, cwd, branches }]   // branches in first-seen order, no repeats
 *
 * Claude Code keeps one folder per working directory, so the reader looks at one session per
 * folder to learn its `cwd` and skips the whole folder unless that is an Archon worktree path.
 * Session files can be large, so only the first HEAD_BYTES of each are read; the cwd and branch
 * are written on every entry, and a worktree's branch is fixed when Archon creates it.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { archonWorktreeRepo } from './archon.mjs';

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

/** Sessions under `projects` that ran in an Archon worktree. A missing folder gives none. */
export function readArchonTranscripts(projects = projectsDir()) {
  const found = [];
  for (const folder of listDir(projects)) {
    if (!folder.isDirectory()) continue;
    const dir = path.join(projects, folder.name);
    const files = listDir(dir)
      .filter((f) => f.isFile() && f.name.endsWith('.jsonl'))
      .map((f) => path.join(dir, f.name))
      .sort();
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
