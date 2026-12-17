#!/usr/bin/env node
/**
 * Installs the Shipped-Via stamp hook (`stamp-hook.mjs`) for /shipping-report.
 *
 * Usage: install-hook.mjs
 *
 * - Copies the stamp script into the data folder (`$SHIPPING_REPORT_HOME`, else `~/.productivity`)
 *   as `hooks/stamp-hook.mjs`, so the hook keeps working wherever this skill lives.
 * - Points git's global `init.templateDir` at `git-template/` in the data folder and puts the
 *   hook there, so every repo created or cloned from now on gets it.
 *
 * It never sets `core.hooksPath`, because `pre-commit install` refuses to run when one is set.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STAMP_SOURCE = fileURLToPath(new URL('./stamp-hook.mjs', import.meta.url));
const HOOK_NAME = 'prepare-commit-msg';
const CHAINED_NAME = `${HOOK_NAME}.pre-shipping-report`;
export const MARKER = '# shipping-report: Shipped-Via stamp hook';

class InstallError extends Error {}

function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (result.error) throw new InstallError(`could not run git: ${result.error.message}`);
  return { status: result.status, out: result.stdout.trim(), err: result.stderr.trim() };
}

function dataDir(env) {
  const override = env.SHIPPING_REPORT_HOME;
  if (override !== undefined) {
    if (override.trim() === '') throw new InstallError('SHIPPING_REPORT_HOME must not be empty');
    return path.resolve(override);
  }
  return path.join(os.homedir(), '.productivity');
}

/** A path as a single-quoted sh word, with forward slashes so Git for Windows' sh accepts it. */
function shQuote(p) {
  return `'${p.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`;
}

/** The hook git runs. It chains to the hook it replaced, then stamps; the stamp never fails it. */
function shim(stampPath) {
  return `#!/bin/sh
${MARKER} (written by install-hook.mjs; re-run it to update)
if [ -n "$SHIPPED_VIA_HOOK_ACTIVE" ]; then exit 0; fi
SHIPPED_VIA_HOOK_ACTIVE=1
export SHIPPED_VIA_HOOK_ACTIVE
chained="$(dirname "$0")/${CHAINED_NAME}"
if [ -x "$chained" ]; then
  "$chained" "$@" || exit $?
fi
node ${shQuote(stampPath)} "$@" >/dev/null 2>&1 || true
exit 0
`;
}

function readIfFile(file) {
  try {
    return fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

/**
 * Write the hook into a hooks folder. A hook already there that is not ours is kept as
 * `prepare-commit-msg.pre-shipping-report`, which ours runs first; one that is ours is refreshed.
 * Returns `installed`, `chained`, `updated`, or `skipped` with a reason.
 */
function installInto(hooksDir, stampPath) {
  fs.mkdirSync(hooksDir, { recursive: true });
  const target = path.join(hooksDir, HOOK_NAME);
  const chained = path.join(hooksDir, CHAINED_NAME);
  const current = readIfFile(target);
  let outcome = 'installed';
  if (current !== null && current.includes(MARKER)) {
    outcome = 'updated';
  } else if (current !== null) {
    if (fs.existsSync(chained)) {
      return { outcome: 'skipped', reason: `both ${HOOK_NAME} and ${CHAINED_NAME} exist and neither is ours` };
    }
    fs.renameSync(target, chained);
    outcome = 'chained';
  } else if (fs.existsSync(target)) {
    return { outcome: 'skipped', reason: `${HOOK_NAME} is not a regular file` };
  }
  fs.writeFileSync(target, shim(stampPath), { mode: 0o755 });
  fs.chmodSync(target, 0o755);
  return { outcome };
}

/** The default sweep roots: the Archon workspaces and the projects folder in the home folder. */
function defaultRoots(env) {
  const archonHome = env.ARCHON_HOME && env.ARCHON_HOME.trim() !== '' ? env.ARCHON_HOME : path.join(os.homedir(), '.archon');
  return [path.join(archonHome, 'workspaces'), path.join(os.homedir(), 'Projects')];
}

const MAX_DEPTH = 6;
const SKIP_DIRS = new Set(['node_modules']);

/**
 * Every git working tree under `root`, to `MAX_DEPTH` folders deep. A folder holding `.git` (a
 * folder, or a file for linked worktrees) is a repo and is not searched further. Symbolic links,
 * `node_modules` and dot-folders are not followed.
 */
function findRepos(root) {
  const repos = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === '.git')) {
      repos.push(dir);
      return;
    }
    if (depth >= MAX_DEPTH) return;
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), depth + 1);
    }
  };
  walk(root, 0);
  return repos;
}

/** The hooks folder git uses for a repo, shared by all its linked worktrees. */
function hooksDirOf(repo) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], repo);
  if (common.status !== 0) return null;
  return path.join(common.out, 'hooks');
}

function sweep(roots, stampPath) {
  const seen = new Set();
  const results = [];
  for (const root of roots) {
    for (const repo of findRepos(root)) {
      const hooksDir = hooksDirOf(repo);
      if (hooksDir === null) {
        results.push({ repo, outcome: 'skipped', reason: 'not a readable git repo' });
        continue;
      }
      const resolved = path.resolve(hooksDir);
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ repo, ...installInto(hooksDir, stampPath) });
    }
  }
  return results;
}

export function install(env) {
  const data = dataDir(env);
  const stampPath = path.join(data, 'hooks', 'stamp-hook.mjs');
  fs.mkdirSync(path.dirname(stampPath), { recursive: true });
  fs.copyFileSync(STAMP_SOURCE, stampPath);

  const templateDir = path.join(data, 'git-template');
  installInto(path.join(templateDir, 'hooks'), stampPath);
  const set = git(['config', '--global', 'init.templateDir', templateDir.replaceAll('\\', '/')]);
  if (set.status !== 0) throw new InstallError(`could not set init.templateDir: ${set.err}`);

  const repos = sweep(defaultRoots(env), stampPath);
  return { templateDir, repos };
}

function main() {
  try {
    const result = install(process.env);
    console.log(`init.templateDir: ${result.templateDir}`);
    for (const r of result.repos) console.log(`${r.outcome}: ${r.repo}${r.reason ? ` (${r.reason})` : ''}`);
    return 0;
  } catch (err) {
    if (!(err instanceof InstallError)) throw err;
    console.error(`install-hook: ${err.message}`);
    return 1;
  }
}

process.exitCode = main();
