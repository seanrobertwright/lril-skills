/**
 * The command-line and environment boundary of the setup script. The app folder, `--into`,
 * `--yes`, `--json` and the templates folder are checked here, before any file is read or
 * written, and a bad value stops the run with an InputError that says what is wrong.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { InputError } from './args.mjs';

export const SETUP_USAGE = 'usage: node setup.mjs <app folder> [--into <folder inside the app>] [--yes] [--json]';

/** The tracking folder, relative to the app folder, when `--into` is not given. */
export const DEFAULT_INTO = path.join('src', 'feature-tracking');

/** The skill's own templates folder. */
export const SKILL_TEMPLATES = fileURLToPath(new URL('../../templates/', import.meta.url));

const BOOLEAN_FLAGS = new Set(['--yes', '--json']);

/** Parse `argv` into `{ app, into, yes, json }`. `into` is null when not given. */
export function parseSetupArgs(argv) {
  let app;
  let into = null;
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (BOOLEAN_FLAGS.has(arg)) {
      if (seen.has(arg)) throw new InputError(`${arg} given twice\n${SETUP_USAGE}`);
      seen.add(arg);
    } else if (arg === '--into') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new InputError(`--into needs a folder\n${SETUP_USAGE}`);
      if (value.trim() === '') throw new InputError(`--into must not be empty\n${SETUP_USAGE}`);
      if (into !== null) throw new InputError(`--into given twice\n${SETUP_USAGE}`);
      into = value;
      i += 1;
    } else if (arg.startsWith('--')) {
      throw new InputError(`unknown argument "${arg}"\n${SETUP_USAGE}`);
    } else if (app === undefined) {
      app = arg;
    } else {
      throw new InputError(`unexpected argument "${arg}"\n${SETUP_USAGE}`);
    }
  }
  if (app === undefined) throw new InputError(`app folder is required\n${SETUP_USAGE}`);
  if (app.trim() === '') throw new InputError(`app folder must not be empty\n${SETUP_USAGE}`);
  return { app, into, yes: seen.has('--yes'), json: seen.has('--json') };
}

function statOrNull(target) {
  try {
    return fs.statSync(target);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

/** The app folder, resolved. It must exist and be a folder. */
export function resolveAppFolder(app) {
  const folder = path.resolve(app);
  const stat = statOrNull(folder);
  if (stat === null) throw new InputError(`app folder does not exist: ${folder}`);
  if (!stat.isDirectory()) throw new InputError(`app folder is not a folder: ${folder}`);
  return folder;
}

/**
 * The tracking folder: `into` (default DEFAULT_INTO) resolved against the app folder. It must be
 * a relative path that stays strictly inside the app folder, and, when it exists, a folder.
 */
export function resolveTrackingFolder(appFolder, into) {
  const given = into ?? DEFAULT_INTO;
  const folder = path.resolve(appFolder, given);
  const rel = path.relative(appFolder, folder);
  if (path.isAbsolute(given) || rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new InputError(`--into must be a folder inside the app folder, given relative to it, not "${given}"`);
  }
  const stat = statOrNull(folder);
  if (stat !== null && !stat.isDirectory()) throw new InputError(`the tracking folder is not a folder: ${folder}`);
  if (!isInside(fs.realpathSync(appFolder), realpathOfDeepestExisting(folder))) {
    throw new InputError(`--into must be a folder inside the app folder; "${given}" leads outside it through a link`);
  }
  return folder;
}

/**
 * A destination folder the runtime fixes, such as `src-tauri/src/feature_tracking` for the Rust
 * templates: `rel` resolved against the app folder. When it exists it must be a folder, and its
 * real path (through any link on the way) must lie inside the app folder.
 */
export function resolveFixedFolder(appFolder, rel) {
  const folder = path.resolve(appFolder, rel);
  const shown = rel.split(path.sep).join('/');
  const stat = statOrNull(folder);
  if (stat !== null && !stat.isDirectory()) throw new InputError(`${shown} in the app folder is not a folder: ${folder}`);
  if (!isInside(fs.realpathSync(appFolder), realpathOfDeepestExisting(folder))) {
    throw new InputError(`${shown} leads outside the app folder through a link; setup will not write there`);
  }
  return folder;
}

/** True when `target` is `root` or below it. Both are real, resolved paths. */
export function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The real path of `target`: its deepest existing ancestor (or itself) resolved through every
 * link, with the parts that do not exist yet appended.
 */
export function realpathOfDeepestExisting(target) {
  const rest = [];
  let current = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...rest.reverse());
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      const parent = path.dirname(current);
      if (parent === current) throw err;
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

/** The templates folder: `$FEATURE_TRACKING_TEMPLATES` when set (tests), else the skill's own. */
export function templatesFolder(env) {
  const override = env.FEATURE_TRACKING_TEMPLATES;
  if (override === undefined) return SKILL_TEMPLATES;
  if (override.trim() === '') throw new InputError('FEATURE_TRACKING_TEMPLATES must not be empty');
  const folder = path.resolve(override);
  const stat = statOrNull(folder);
  if (stat === null || !stat.isDirectory()) throw new InputError(`FEATURE_TRACKING_TEMPLATES is not a folder: ${folder}`);
  return folder;
}
