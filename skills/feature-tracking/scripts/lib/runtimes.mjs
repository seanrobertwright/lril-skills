/**
 * The app runtimes setup knows, how each is detected, and which template folders it copies.
 *
 * Each runtime is `{ id, label, detect(appFolder, packageJson), templates, rust }`. `detect`
 * returns true when the app is that runtime. `templates` lists the folders inside the templates
 * folder whose files are copied, keeping their paths, into the app's tracking folder. `rust`,
 * when present, is `{ folder, into }`: the files of template folder `folder` are copied, without
 * that folder's name, into `into`, a path relative to the app folder.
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

/** The Tauri config file names, any one of which in `src-tauri/` marks a Tauri project. */
export const TAURI_CONFIGS = ['tauri.conf.json', 'tauri.conf.json5', 'Tauri.toml'];

/** The packages whose presence in package.json says the app means to be a Tauri app. */
const TAURI_PACKAGES = ['@tauri-apps/api', '@tauri-apps/cli'];

function isFile(target) {
  try {
    return fs.statSync(target).isFile();
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
    throw err;
  }
}

function hasTauriConfig(appFolder) {
  return TAURI_CONFIGS.some((name) => isFile(path.join(appFolder, 'src-tauri', name)));
}

export const RUNTIMES = [
  {
    id: 'electron',
    label: 'Electron',
    detect: (_appFolder, pkg) => pkg !== null && listsDependency(pkg, 'electron'),
    templates: ['core', 'electron'],
  },
  {
    id: 'tauri',
    label: 'Tauri',
    detect: (appFolder) => hasTauriConfig(appFolder),
    templates: ['core', 'tauri'],
    rust: { folder: 'tauri-rust', into: path.join('src-tauri', 'src', 'feature_tracking') },
  },
];

const SUPPORTED =
  'an Electron project (a package.json listing electron in dependencies or devDependencies) or a Tauri project (a src-tauri folder holding tauri.conf.json, tauri.conf.json5 or Tauri.toml)';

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
    throw new InputError(`${appFolder} has no package.json and no src-tauri config, so it is not an Electron or Tauri project. Setup supports ${SUPPORTED}.`);
  }
  const tauriPackage = TAURI_PACKAGES.find((name) => listsDependency(pkg, name));
  if (tauriPackage) {
    throw new InputError(`${appFolder} lists ${tauriPackage} but has no src-tauri folder with ${TAURI_CONFIGS.join(', ')}, so setup cannot tell where the Rust side lives. Run setup on the folder that holds src-tauri.`);
  }
  throw new InputError(`${appFolder} is not an Electron or Tauri project: its package.json does not list electron, and it has no src-tauri config. Setup supports ${SUPPORTED}.`);
}
