#!/usr/bin/env node
/**
 * Shipped-Via stamp: git's `prepare-commit-msg` and `commit-msg` hook for /shipping-report.
 *
 * Usage (git calls it): stamp-hook.mjs <commit-msg-file> [source] [sha]
 *
 * Appends a `Shipped-Via: <channel>` trailer naming the channel that made the commit. A message
 * that already carries a `Shipped-Via:` trailer is left exactly as it is. A message with no
 * content yet is left alone too: `prepare-commit-msg` runs before the editor opens, so an editor
 * commit is stamped by `commit-msg`, after the message is typed. The hook never blocks a commit:
 * any error leaves the message untouched and the process exits 0.
 *
 * The installer imports `dataDir` and `comparable` from here, so both scripts share one rule.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function git(args, input) {
  const result = spawnSync('git', args, { encoding: 'utf8', input, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** A variable counts as set only when it holds something other than whitespace. */
function isSet(env, key) {
  return typeof env[key] === 'string' && env[key].trim() !== '';
}

/** A path in comparable form: real (no 8.3 names or links), forward slashes, case-folded on Windows. */
export function comparable(p) {
  let real = p;
  try {
    real = fs.realpathSync.native(p);
  } catch {
    // Keep the path as given when it cannot be resolved.
  }
  const slashed = path.resolve(real).replaceAll('\\', '/');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/**
 * Inside an Archon worktree when the commit's working directory sits under an Archon
 * `workspaces/` folder: `$ARCHON_HOME/workspaces/` when set, or any `.archon/workspaces/`.
 * Inside an Archon run when Archon marks the process as a workflow node execution.
 */
function inArchon(env, cwd) {
  if (isSet(env, 'ARCHON_NODE_EXECUTION')) return true;
  const here = `${comparable(cwd)}/`;
  if (here.includes('/.archon/workspaces/')) return true;
  if (isSet(env, 'ARCHON_HOME')) {
    const workspaces = `${comparable(path.join(env.ARCHON_HOME, 'workspaces'))}/`;
    if (here.startsWith(workspaces)) return true;
  }
  return false;
}

/**
 * The data folder: `$SHIPPING_REPORT_HOME` when defined, else `~/.productivity`. Throws when
 * `SHIPPING_REPORT_HOME` is defined but blank: the installer reports that, and the hook treats it
 * like a missing config (no factory check).
 */
export function dataDir(env) {
  if (!Object.hasOwn(env, 'SHIPPING_REPORT_HOME')) return path.join(os.homedir(), '.productivity');
  if (!isSet(env, 'SHIPPING_REPORT_HOME')) throw new Error('SHIPPING_REPORT_HOME must not be empty');
  return path.resolve(env.SHIPPING_REPORT_HOME);
}

/** A list of non-empty strings from the config, or an empty list for anything else. */
function patterns(value) {
  return Array.isArray(value) ? value.filter((p) => typeof p === 'string' && p.trim() !== '') : [];
}

/** `*` matches any run of characters; everything else matches itself. */
function globMatches(glob, name) {
  const source = glob.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${source}$`).test(name);
}

/**
 * The Software Factory matcher from `config.json` in the data folder: `factory.workflows` and
 * `factory.packs` are lists of name globs, checked against the Archon workflow and pack names in
 * `ARCHON_WORKFLOW_NAME` and `ARCHON_PACK_NAME`. A missing, unreadable or malformed config
 * means no factory check.
 */
function inFactory(env) {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(path.join(dataDir(env), 'config.json'), 'utf8'));
  } catch {
    return false;
  }
  const factory = config !== null && typeof config === 'object' && Object.hasOwn(config, 'factory') ? config.factory : null;
  if (factory === null || typeof factory !== 'object') return false;
  const checks = [
    [Object.hasOwn(factory, 'workflows') ? factory.workflows : [], 'ARCHON_WORKFLOW_NAME'],
    [Object.hasOwn(factory, 'packs') ? factory.packs : [], 'ARCHON_PACK_NAME'],
  ];
  return checks.some(([globs, key]) => isSet(env, key) && patterns(globs).some((g) => globMatches(g, env[key].trim())));
}

/**
 * Decide the channel from the environment and the commit's working directory, highest first:
 * factory, archon, cloud, quay, terminal. When a channel above quay wins while
 * `QUAY_TERMINAL_ID` is set, `launchedFrom` is `quay`.
 */
export function channelFor(env, cwd) {
  const inQuay = isSet(env, 'QUAY_TERMINAL_ID');
  const launchedFrom = inQuay ? 'quay' : null;
  if (inFactory(env)) return { channel: 'factory', launchedFrom };
  if (inArchon(env, cwd)) return { channel: 'archon', launchedFrom };
  if (isSet(env, 'CLAUDE_CODE_REMOTE')) return { channel: 'cloud', launchedFrom };
  if (inQuay) return { channel: 'quay', launchedFrom: null };
  return { channel: 'terminal', launchedFrom: null };
}

export function stamp(msgFile, env, cwd) {
  const message = fs.readFileSync(msgFile, 'utf8');
  // Nothing written yet (an editor commit): a trailer would stop git aborting an empty commit.
  if (git(['stripspace', '--strip-comments'], message).trim() === '') return;
  const existing = git(['interpret-trailers', '--parse'], message);
  if (/^shipped-via\s*:/im.test(existing)) return;
  const { channel, launchedFrom } = channelFor(env, cwd);
  const trailers = ['--trailer', `Shipped-Via: ${channel}`];
  if (launchedFrom) trailers.push('--trailer', `Shipped-Launched-From: ${launchedFrom}`);
  const out = git(['interpret-trailers', '--where', 'end', '--if-exists', 'doNothing', ...trailers], message);
  fs.writeFileSync(msgFile, out);
}

/** True when node was started on this file, rather than it being imported by the installer. */
function isEntryPoint() {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  try {
    stamp(process.argv[2], process.env, process.cwd());
  } catch {
    // Never block a commit.
  }
  process.exit(0);
}
