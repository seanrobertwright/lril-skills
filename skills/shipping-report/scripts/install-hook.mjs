#!/usr/bin/env node
/**
 * Installs the Shipped-Via stamp hook (`stamp-hook.mjs`) for /shipping-report.
 *
 * Usage: install-hook.mjs [--dry-run] [--root <dir>]...
 *        install-hook.mjs --check      say whether the hook is installed; changes nothing
 *
 * - Copies the stamp script into the data folder (`$SHIPPING_REPORT_HOME`, else `~/.productivity`)
 *   as `hooks/stamp-hook.mjs`, so the hook keeps working wherever this skill lives.
 * - Points git's global `init.templateDir` at `git-template/` in the data folder and puts the
 *   hooks there, so every repo created or cloned from now on gets them.
 * - Sweeps existing repos under the sweep roots and puts the hooks into each.
 *
 * The stamp is installed as both `prepare-commit-msg` (stamps `-m` commits) and `commit-msg`
 * (stamps a message typed in the editor, which `prepare-commit-msg` sees before it is written).
 *
 * It never sets `core.hooksPath`, because `pre-commit install` refuses to run when one is set.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { comparable, dataDir as sharedDataDir } from './stamp-hook.mjs';

const STAMP_SOURCE = fileURLToPath(new URL('./stamp-hook.mjs', import.meta.url));
const HOOK_NAMES = ['prepare-commit-msg', 'commit-msg'];
const chainedName = (hook) => `${hook}.pre-shipping-report`;
export const MARKER = '# shipping-report: Shipped-Via stamp hook';

/** What happened to one hook in one hooks folder. */
const Outcome = Object.freeze({
  installed: 'installed',
  chained: 'chained',
  updated: 'updated',
  skipped: 'skipped',
});

/** How a dry run words each outcome. */
const DRY_RUN_LABEL = Object.freeze({
  [Outcome.installed]: 'would install',
  [Outcome.chained]: 'would chain',
  [Outcome.updated]: 'would update',
  [Outcome.skipped]: Outcome.skipped,
});

/** A failure the installer explains. `usage` marks a bad command line. */
class InstallError extends Error {
  constructor(message, { usage = false } = {}) {
    super(message);
    this.usage = usage;
  }
}

const USAGE = 'usage: install-hook.mjs [--dry-run] [--root <dir>]... | --check';

function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (result.error) throw new InstallError(`could not run git: ${result.error.message}`);
  return { status: result.status, out: result.stdout.trim(), err: result.stderr.trim() };
}

/** The data folder, by the same rule the stamp uses, with a blank override reported as an error. */
function dataDir(env) {
  try {
    return sharedDataDir(env);
  } catch (err) {
    throw new InstallError(err.message);
  }
}

/** A path with forward slashes, the form Git for Windows' sh and git config both accept. */
function posixPath(p) {
  return p.replaceAll('\\', '/');
}

/** A path as a single-quoted sh word. */
function shQuote(p) {
  return `'${posixPath(p).replaceAll("'", "'\\''")}'`;
}

/** The hook git runs. It chains to the hook it replaced, then stamps; the stamp never fails it. */
function shim(stampPath, hook) {
  return `#!/bin/sh
${MARKER} (written by install-hook.mjs; re-run it to update)
if [ -n "$SHIPPED_VIA_HOOK_ACTIVE" ]; then exit 0; fi
SHIPPED_VIA_HOOK_ACTIVE=1
export SHIPPED_VIA_HOOK_ACTIVE
chained="$(dirname "$0")/${chainedName(hook)}"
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
 * Write one hook into a hooks folder. A hook already there that is not ours is kept as
 * `<hook>.pre-shipping-report`, which ours runs first; one that is ours is refreshed. Returns an
 * `Outcome`, with a reason when skipped. With `dryRun`, decides the outcome and writes nothing.
 */
function installHook(hooksDir, hook, stampPath, dryRun) {
  const target = path.join(hooksDir, hook);
  const chained = path.join(hooksDir, chainedName(hook));
  const current = readIfFile(target);
  let outcome = Outcome.installed;
  if (current !== null && current.includes(MARKER)) {
    outcome = Outcome.updated;
  } else if (current !== null) {
    if (fs.existsSync(chained)) {
      return { hook, outcome: Outcome.skipped, reason: `both ${hook} and ${chainedName(hook)} exist and neither is ours` };
    }
    outcome = Outcome.chained;
  } else if (fs.existsSync(target)) {
    return { hook, outcome: Outcome.skipped, reason: `${hook} is not a regular file` };
  }
  if (dryRun) return { hook, outcome };
  fs.mkdirSync(hooksDir, { recursive: true });
  if (outcome === Outcome.chained) fs.renameSync(target, chained);
  fs.writeFileSync(target, shim(stampPath, hook), { mode: 0o755 });
  fs.chmodSync(target, 0o755);
  return { hook, outcome };
}

/** Write every stamp hook into a hooks folder: one result per hook. */
function installInto(hooksDir, stampPath, dryRun) {
  return HOOK_NAMES.map((hook) => installHook(hooksDir, hook, stampPath, dryRun));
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
        results.push({ repo, outcome: Outcome.skipped, reason: 'not a readable git repo' });
        continue;
      }
      const own = git(['config', '--local', '--get', 'core.hooksPath'], repo);
      if (own.status === 0) {
        results.push({ repo, outcome: Outcome.skipped, reason: `sets its own core.hooksPath (${own.out})` });
        continue;
      }
      const key = comparable(hooksDir);
      if (seen.has(key)) continue;
      seen.add(key);
      for (const result of installInto(hooksDir, stampPath, dryRun)) results.push({ repo, ...result });
    }
  }
  return results;
}

/**
 * Parse the command line: `--root <dir>` (repeatable) and `--dry-run`, or `--check` alone.
 * Anything else is an error.
 */
function parseArgs(argv) {
  const roots = [];
  let dryRun = false;
  let check = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--check') {
      check = true;
    } else if (arg === '--root') {
      const value = argv[i + 1];
      if (value === undefined || value.trim() === '') throw new InstallError('--root needs a folder path', { usage: true });
      roots.push(path.resolve(value));
      i += 1;
    } else {
      throw new InstallError(`unknown argument ${arg} (${USAGE})`, { usage: true });
    }
  }
  if (check && argv.length > 1) throw new InstallError(`--check takes no other arguments (${USAGE})`, { usage: true });
  return { roots, dryRun, check };
}

/**
 * Whether the stamp hook is installed: the stamp copied to the data folder, and both hooks in the
 * template folder git's global `init.templateDir` names, with no global or system
 * `core.hooksPath` to stop git running them. Reads only; returns `{ installed, problems }`. It
 * cannot tell whether every existing repo was swept.
 */
export function hookStatus(env) {
  const problems = [];
  const stampPath = path.join(dataDir(env), 'hooks', 'stamp-hook.mjs');
  if (!fs.existsSync(stampPath)) problems.push(`no stamp at ${stampPath}`);
  const template = git(['config', '--global', '--path', '--get', 'init.templateDir']);
  if (template.status !== 0 || template.out === '') {
    problems.push('init.templateDir is not set');
  } else {
    for (const hook of HOOK_NAMES) {
      const current = readIfFile(path.join(path.resolve(template.out), 'hooks', hook));
      if (current === null || !current.includes(MARKER)) problems.push(`no ${hook} stamp hook in ${template.out}`);
    }
  }
  for (const scope of ['--system', '--global']) {
    const set = git(['config', scope, '--get', 'core.hooksPath']);
    if (set.status === 0) problems.push(`core.hooksPath is set in ${scope.slice(2)} git config (${set.out})`);
  }
  return { installed: problems.length === 0, problems };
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
  return installWith(env, parseArgs(argv));
}

function installWith(env, args) {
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
    const set = git(['config', '--global', 'init.templateDir', posixPath(templateDir)]);
    if (set.status !== 0) throw new InstallError(`could not set init.templateDir: ${set.err}`);
  }

  const repos = sweep(roots, stampPath, dryRun);
  return { dryRun, stampPath, templateDir, setTemplateDir, template, roots, repos };
}

/**
 * Run the installer for a command line and print what it did (or, with `--dry-run`, what it would
 * do; with `--check`, whether the hook is installed). Returns the exit code: 0 done, 1 failure,
 * `usageExit` for a bad command line.
 */
export function runInstaller(argv, env, { usageExit = 1 } = {}) {
  try {
    const args = parseArgs(argv);
    if (args.check) {
      const status = hookStatus(env);
      console.log(status.installed ? 'Stamp hook: installed' : `Stamp hook: not installed (${status.problems.join('; ')})`);
      return 0;
    }
    const result = installWith(env, args);
    const would = result.dryRun ? 'would ' : '';
    const label = (outcome) => (result.dryRun ? DRY_RUN_LABEL[outcome] : outcome);
    const line = (r, where) => `${label(r.outcome)}: ${where}${r.hook ? ` [${r.hook}]` : ''}${r.reason ? ` (${r.reason})` : ''}`;
    if (result.dryRun) console.log('dry run: nothing has been changed');
    console.log(`${would}copy the stamp to ${result.stampPath}`);
    console.log(`${would}${result.setTemplateDir ? 'set' : 'keep'} init.templateDir: ${result.templateDir}`);
    for (const r of result.template) console.log(line(r, `template hooks in ${result.templateDir}`));
    console.log(`sweep roots: ${result.roots.join(', ')}`);
    for (const r of result.repos) console.log(line(r, r.repo));
    return 0;
  } catch (e) {
    if (!(e instanceof InstallError)) throw e;
    console.error(`install-hook: ${e.message}`);
    return e.usage ? usageExit : 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = runInstaller(process.argv.slice(2), process.env);
}
