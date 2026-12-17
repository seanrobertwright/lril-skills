#!/usr/bin/env node
/**
 * Installs the Shipped-Via stamp hook (`stamp-hook.mjs`) for /shipping-report.
 *
 * Usage: install-hook.mjs [--dry-run] [--root <dir>]...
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
 * Returns `installed`, `chained`, `updated`, or `skipped` with a reason. With `dryRun`, decides
 * the outcome and writes nothing.
 */
function installInto(hooksDir, stampPath, dryRun) {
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
    outcome = 'chained';
  } else if (fs.existsSync(target)) {
    return { outcome: 'skipped', reason: `${HOOK_NAME} is not a regular file` };
  }
  if (dryRun) return { outcome };
  fs.mkdirSync(hooksDir, { recursive: true });
  if (outcome === 'chained') fs.renameSync(target, chained);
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

function sweep(roots, stampPath, dryRun) {
  const seen = new Set();
  const results = [];
  for (const root of roots) {
    for (const repo of findRepos(root)) {
      const hooksDir = hooksDirOf(repo);
      if (hooksDir === null) {
        results.push({ repo, outcome: 'skipped', reason: 'not a readable git repo' });
        continue;
      }
      const own = git(['config', '--local', '--get', 'core.hooksPath'], repo);
      if (own.status === 0) {
        results.push({ repo, outcome: 'skipped', reason: `sets its own core.hooksPath (${own.out})` });
        continue;
      }
      const resolved = path.resolve(hooksDir);
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ repo, ...installInto(hooksDir, stampPath, dryRun) });
    }
  }
  return results;
}

/** Parse the command line: `--root <dir>` (repeatable) and `--dry-run`. Anything else is an error. */
function parseArgs(argv) {
  const roots = [];
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--root') {
      const value = argv[i + 1];
      if (value === undefined || value.trim() === '') throw new InstallError('--root needs a folder path');
      roots.push(path.resolve(value));
      i += 1;
    } else {
      throw new InstallError(`unknown argument ${arg} (usage: install-hook.mjs [--dry-run] [--root <dir>]...)`);
    }
  }
  return { roots, dryRun };
}

/**
 * The sweep roots from `config.json` in the data folder: `sweepRoots`, a list of folder paths
 * (`~/` expands to the home folder). Returns null when there is no config or no such key.
 */
function configuredRoots(data) {
  const file = path.join(data, 'config.json');
  if (!fs.existsSync(file)) return null;
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new InstallError(`${file} is not valid JSON (${err.message})`);
  }
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new InstallError(`${file} must hold a JSON object`);
  }
  if (!Object.hasOwn(config, 'sweepRoots')) return null;
  const roots = config.sweepRoots;
  if (!Array.isArray(roots)) throw new InstallError(`${file}: sweepRoots must be a list of folder paths`);
  return roots.map((root, i) => {
    if (typeof root !== 'string' || root.trim() === '') {
      throw new InstallError(`${file}: sweepRoots[${i}] must be a non-empty folder path`);
    }
    return path.resolve(root.startsWith('~/') ? path.join(os.homedir(), root.slice(2)) : root);
  });
}

export function install(env, argv) {
  const args = parseArgs(argv);
  const data = dataDir(env);
  const roots = args.roots.length ? args.roots : (configuredRoots(data) ?? defaultRoots(env));
  // With a global or system hooks path, git never runs a repo's own hooks, so installing is
  // pointless; and pre-commit refuses to install there too. Command-line config (set by a
  // terminal multiplexer for its own session) is deliberately not checked.
  for (const scope of ['--system', '--global']) {
    const set = git(['config', scope, '--get', 'core.hooksPath']);
    if (set.status === 0) {
      throw new InstallError(
        `core.hooksPath is set in ${scope.slice(2)} git config (${set.out}), so git would never run the hook. ` +
          'Unset it (git config ' + scope + ' --unset-all core.hooksPath) and run this again.',
      );
    }
  }
  const { dryRun } = args;
  const stampPath = path.join(data, 'hooks', 'stamp-hook.mjs');
  if (!dryRun) {
    fs.mkdirSync(path.dirname(stampPath), { recursive: true });
    fs.copyFileSync(STAMP_SOURCE, stampPath);
  }

  // An init.templateDir the user already has is kept, and the hook goes into it.
  const existing = git(['config', '--global', '--path', '--get', 'init.templateDir']);
  const templateDir = existing.status === 0 && existing.out !== '' ? path.resolve(existing.out) : path.join(data, 'git-template');
  const template = installInto(path.join(templateDir, 'hooks'), stampPath, dryRun);
  const setTemplateDir = existing.status !== 0 || existing.out === '';
  if (setTemplateDir && !dryRun) {
    const set = git(['config', '--global', 'init.templateDir', templateDir.replaceAll('\\', '/')]);
    if (set.status !== 0) throw new InstallError(`could not set init.templateDir: ${set.err}`);
  }

  const repos = sweep(roots, stampPath, dryRun);
  return { dryRun, stampPath, templateDir, setTemplateDir, template, roots, repos };
}

function main() {
  try {
    const result = install(process.env, process.argv.slice(2));
    const would = result.dryRun ? 'would ' : '';
    const verbs = { installed: 'install', chained: 'chain', updated: 'update' };
    const label = (outcome) => (result.dryRun && Object.hasOwn(verbs, outcome) ? `would ${verbs[outcome]}` : outcome);
    const line = (r, where) => `${label(r.outcome)}: ${where}${r.reason ? ` (${r.reason})` : ''}`;
    if (result.dryRun) console.log('dry run: nothing has been changed');
    console.log(`${would}copy the stamp to ${result.stampPath}`);
    console.log(`${would}${result.setTemplateDir ? 'set' : 'keep'} init.templateDir: ${result.templateDir}`);
    console.log(line(result.template, `template hook in ${result.templateDir}`));
    console.log(`sweep roots: ${result.roots.join(', ')}`);
    for (const r of result.repos) console.log(line(r, r.repo));
    return 0;
  } catch (err) {
    if (!(err instanceof InstallError)) throw err;
    console.error(`install-hook: ${err.message}`);
    return 1;
  }
}

process.exitCode = main();
