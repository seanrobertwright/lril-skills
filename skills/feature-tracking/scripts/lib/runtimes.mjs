/**
 * The app runtimes setup knows, how each is detected, and which template folders it copies.
 *
 * Each runtime is `{ id, label, detect(appFolder, packageJson), templates }`. `detect` returns
 * true when the app is that runtime. `templates` lists the folders inside the templates folder
 * whose files are copied, keeping their paths, into the app's tracking folder. A later runtime
 * (Tauri) is one more entry here.
 */

import fs from 'node:fs';
import path from 'node:path';

import { InputError } from './args.mjs';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** True when `pkg` lists `name` under `dependencies` or `devDependencies`. */
function listsDependency(pkg, name) {
  return ['dependencies', 'devDependencies'].some((field) => isPlainObject(pkg[field]) && Object.hasOwn(pkg[field], name));
}

export const RUNTIMES = [
  {
    id: 'electron',
    label: 'Electron',
    detect: (_appFolder, pkg) => pkg !== null && listsDependency(pkg, 'electron'),
    templates: ['core', 'electron'],
  },
];

const SUPPORTED = 'an Electron project (a package.json listing electron in dependencies or devDependencies)';

/** The app's package.json as an object, or null when it has none. Bad JSON is an InputError. */
function readPackageJson(appFolder) {
  const file = path.join(appFolder, 'package.json');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch (err) {
    throw new InputError(`package.json ${file} is not valid JSON: ${err.message}`);
  }
  if (!isPlainObject(pkg)) throw new InputError(`package.json ${file} is not valid JSON: it is not an object`);
  return pkg;
}

/**
 * The one runtime the app folder is. A folder that matches none, or more than one, is refused
 * with an InputError, before anything is written.
 */
export function detectRuntime(appFolder) {
  const pkg = readPackageJson(appFolder);
  const matches = RUNTIMES.filter((runtime) => runtime.detect(appFolder, pkg));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new InputError(`${appFolder} looks like more than one kind of app (${matches.map((r) => r.label).join(', ')}); setup cannot tell which to set up`);
  }
  if (pkg === null) {
    throw new InputError(`${appFolder} has no package.json, so it is not an Electron project. Setup supports ${SUPPORTED}.`);
  }
  throw new InputError(`${appFolder} is not an Electron project: its package.json does not list electron in dependencies or devDependencies. Setup supports ${SUPPORTED}.`);
}
