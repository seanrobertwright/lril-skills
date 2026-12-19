/**
 * What setup would do to an app's tracking folder: for each template file, compare the app's copy
 * with the template by their version headers, and decide whether to copy, upgrade or leave it.
 *
 * A template version header is the first line of every template file:
 * `// feature-tracking template: <path> v<version>` (see the templates README).
 *
 * File states:
 *
 * - `new`: the app has no copy; setup copies it
 * - `current`: the copy's header names the same path and version; left alone
 * - `stale`: the copy's header names the same path and an older version; setup replaces it
 * - `newer`: the copy's header names the same path and a newer version; left alone
 * - `unrecognised`: the copy has no header for this path, is not a file, or the path to it
 *   (from the tracking folder down) passes through a symbolic link or junction; left alone
 *
 * Only the template paths and the plan file are ever written. Any other file in the tracking
 * folder is never read or written. Writes never follow a link out of the tracking folder: a path
 * through a link is never written, a new file is created exclusively (`wx`), a stale file is
 * replaced by renaming a temporary file from the same folder over it, and the real path of each
 * target's folder is checked to lie inside the real tracking folder just before writing.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { isInside } from './setup-args.mjs';

const HEADER_RE = /^\/\/ feature-tracking template: (\S+) v([1-9]\d*)$/;

/** The plan module setup creates when the tracking folder has none. */
export const PLAN_FILE = 'plan.ts';

export const EMPTY_PLAN = `/**
 * The tracking plan: one entry per feature, with its events, their props and what success
 * means. \`track()\` is typed from it and \`/feature-tracking analyse\` reads it. Add a feature
 * with \`/feature-tracking instrument\`. Setup created this file and never changes it.
 */
export const plan = {} as const;
`;

/** `{ path, version }` from the first line of `text`, or null when it has no header. */
export function readHeader(text) {
  const firstLine = text.split('\n', 1)[0].replace(/\r$/, '');
  const match = HEADER_RE.exec(firstLine);
  return match ? { path: match[1], version: Number(match[2]) } : null;
}

/** The files of `folders` inside `root`, as sorted `/`-separated paths relative to `root`. */
export function listTemplates(root, folders) {
  const files = [];
  for (const folder of folders) {
    const dir = path.join(root, folder);
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      files.push(path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
    }
  }
  return files.sort();
}

/** The cell count above which `lineDiff` estimates instead of computing a longest common subsequence. */
const MAX_DIFF_CELLS = 4_000_000;

/**
 * How many lines an upgrade from `oldText` to `newText` adds and removes, ignoring line-ending
 * differences: `{ added, removed }`. Exact (by longest common subsequence) for files of the
 * templates' size; for very large files, a count of lines present in one and not the other.
 */
export function lineDiff(oldText, newText) {
  const a = oldText.split(/\r?\n/);
  const b = newText.split(/\r?\n/);
  if (a.length * b.length > MAX_DIFF_CELLS) return multisetDiff(a, b);
  const width = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i * width + j] = a[i] === b[j] ? lcs[(i + 1) * width + j + 1] + 1 : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }
  const common = lcs[0];
  return { added: b.length - common, removed: a.length - common };
}

function multisetDiff(a, b) {
  const counts = new Map();
  for (const line of a) counts.set(line, (counts.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of b) {
    const n = counts.get(line) ?? 0;
    if (n > 0) counts.set(line, n - 1);
    else added += 1;
  }
  let removed = 0;
  for (const n of counts.values()) removed += n;
  return { added, removed };
}

function lstatOrNull(target) {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

/**
 * What is at `target`, checked with `lstat` on every path part from `trackingFolder` down:
 * `{ kind: 'missing' }`, `{ kind: 'link' }` when any part is a symbolic link or junction,
 * `{ kind: 'other' }` when the target or a parent part is not a file or folder as expected, or
 * `{ kind: 'file' }`.
 */
function inspectTarget(trackingFolder, target) {
  const parts = path.relative(trackingFolder, target).split(path.sep);
  let current = trackingFolder;
  for (let i = 0; i < parts.length; i += 1) {
    current = path.join(current, parts[i]);
    const stat = lstatOrNull(current);
    if (stat === null) return { kind: 'missing' };
    if (stat.isSymbolicLink()) return { kind: 'link' };
    const last = i === parts.length - 1;
    if (last ? !stat.isFile() : !stat.isDirectory()) return { kind: 'other' };
  }
  return { kind: 'file' };
}

/** The state of one template file against the app's copy, with what an upgrade would change. */
function compareFile(templatesRoot, trackingFolder, file) {
  const templateText = fs.readFileSync(path.join(templatesRoot, file), 'utf8');
  const template = readHeader(templateText);
  if (template === null || template.path !== file) {
    throw new Error(`template ${file} does not start with its version header`);
  }
  const target = path.join(trackingFolder, ...file.split('/'));
  const base = { path: file, target, to: template.version, templateText };
  const found = inspectTarget(trackingFolder, target);
  if (found.kind === 'missing') return { ...base, state: 'new', from: null };
  if (found.kind === 'link') return { ...base, state: 'unrecognised', from: null, reason: 'a symbolic link or junction is on its path' };
  if (found.kind === 'other') return { ...base, state: 'unrecognised', from: null, reason: 'not a file' };
  const copyText = fs.readFileSync(target, 'utf8');
  const copy = readHeader(copyText);
  if (copy === null || copy.path !== file) {
    return { ...base, state: 'unrecognised', from: null, reason: 'no template header for this file' };
  }
  if (copy.version === template.version) return { ...base, state: 'current', from: copy.version };
  if (copy.version > template.version) return { ...base, state: 'newer', from: copy.version };
  return { ...base, state: 'stale', from: copy.version, ...lineDiff(copyText, templateText) };
}

/**
 * What setup would do: `{ trackingFolder, files, plan }`. `files` holds one entry per template
 * file of `folders` (see the file states above); `plan` is `{ path, target, state }` with state
 * `new`, `exists` (any file, left alone) or `unrecognised` (a link or not a file, left alone).
 */
export function planCopy(templatesRoot, folders, trackingFolder) {
  const files = listTemplates(templatesRoot, folders).map((file) => compareFile(templatesRoot, trackingFolder, file));
  const planTarget = path.join(trackingFolder, PLAN_FILE);
  const found = inspectTarget(trackingFolder, planTarget).kind;
  const state = found === 'missing' ? 'new' : found === 'file' ? 'exists' : 'unrecognised';
  return { trackingFolder, files, plan: { path: PLAN_FILE, target: planTarget, state } };
}

/** Create the target's folder and check its real path lies inside the real tracking folder. */
function prepareFolder(realTracking, target) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  if (!isInside(realTracking, fs.realpathSync(dir))) {
    throw new Error(`refusing to write ${target}: its folder resolves outside the tracking folder`);
  }
}

/** Replace `target` by writing a temporary file beside it and renaming it over the target. */
function replaceFile(target, text) {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(temp, text, { flag: 'wx' });
  try {
    fs.renameSync(temp, target);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

/** Write what `planCopy` decided: new and stale template files, and the plan when it is new. */
export function applyCopy({ trackingFolder, files, plan }) {
  fs.mkdirSync(trackingFolder, { recursive: true });
  const realTracking = fs.realpathSync(trackingFolder);
  const written = [];
  for (const file of files) {
    if (file.state !== 'new' && file.state !== 'stale') continue;
    prepareFolder(realTracking, file.target);
    if (file.state === 'new') fs.writeFileSync(file.target, file.templateText, { flag: 'wx' });
    else replaceFile(file.target, file.templateText);
    written.push(file.path);
  }
  if (plan.state === 'new') {
    prepareFolder(realTracking, plan.target);
    fs.writeFileSync(plan.target, EMPTY_PLAN, { flag: 'wx' });
    written.push(plan.path);
  }
  return written;
}
