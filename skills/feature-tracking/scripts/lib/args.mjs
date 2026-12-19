/**
 * The command-line and environment boundary of the analyse script. Every flag, the app id, the
 * data home and the paths they name are checked here, before any file is read, and a bad value
 * stops the run with an InputError that says what is wrong.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const USAGE = 'usage: node analyse.mjs <app id> --plan <plan file> [--from <folder>] [--json]';

/** Bad input from the person running the script. The CLI prints the message and exits 2. */
export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InputError';
  }
}

const APP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const VALUE_FLAGS = { '--from': 'a folder', '--plan': 'a file' };

/** Parse `argv` into `{ app, plan, from, json }`. `from` is null when not given. */
export function parseArgs(argv) {
  let app;
  const values = { '--from': null, '--plan': null };
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      if (json) throw new InputError(`--json given twice\n${USAGE}`);
      json = true;
    } else if (Object.hasOwn(VALUE_FLAGS, arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new InputError(`${arg} needs ${VALUE_FLAGS[arg]}\n${USAGE}`);
      if (value.trim() === '') throw new InputError(`${arg} must not be empty\n${USAGE}`);
      if (values[arg] !== null) throw new InputError(`${arg} given twice\n${USAGE}`);
      values[arg] = value;
      i += 1;
    } else if (arg.startsWith('--')) {
      throw new InputError(`unknown argument "${arg}"\n${USAGE}`);
    } else if (app === undefined) {
      app = arg;
    } else {
      throw new InputError(`unexpected argument "${arg}"\n${USAGE}`);
    }
  }
  if (app === undefined) throw new InputError(`app id is required\n${USAGE}`);
  if (app.trim() === '') throw new InputError(`app id must not be empty\n${USAGE}`);
  if (!APP_ID_RE.test(app)) {
    throw new InputError(`app id "${app}" must use only letters, digits, ".", "_" and "-", and start with a letter or digit`);
  }
  if (values['--plan'] === null) throw new InputError(`--plan is required\n${USAGE}`);
  return { app, plan: values['--plan'], from: values['--from'], json };
}

/** The data home: `$FEATURE_TRACKING_HOME` when set (tests), else `~/.feature-tracking`. */
export function dataHome(env) {
  const override = env.FEATURE_TRACKING_HOME;
  if (override !== undefined) {
    if (override.trim() === '') throw new InputError('FEATURE_TRACKING_HOME must not be empty');
    return path.resolve(override);
  }
  return path.join(os.homedir(), '.feature-tracking');
}

function statOrNull(target) {
  try {
    return fs.statSync(target);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

/** The inbox folder to read: `--from`, or `<home>/<app>/inbox`. It must exist and be a folder. */
export function resolveInbox({ app, from }, home) {
  if (from !== null) {
    const folder = path.resolve(from);
    const stat = statOrNull(folder);
    if (stat === null) throw new InputError(`--from folder does not exist: ${folder}`);
    if (!stat.isDirectory()) throw new InputError(`--from is not a folder: ${folder}`);
    return folder;
  }
  const folder = path.join(home, app, 'inbox');
  const stat = statOrNull(folder);
  if (stat === null || !stat.isDirectory()) {
    throw new InputError(`inbox folder does not exist: ${folder}\nDrop exported run files there, or pass --from <folder>.`);
  }
  return folder;
}

/** The plan file named by `--plan`, resolved. It must exist and be a file. */
export function resolvePlanFile({ plan }) {
  const file = path.resolve(plan);
  const stat = statOrNull(file);
  if (stat === null) throw new InputError(`--plan file does not exist: ${file}`);
  if (!stat.isFile()) throw new InputError(`--plan is not a file: ${file}`);
  return file;
}
