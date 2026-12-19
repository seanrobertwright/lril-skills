#!/usr/bin/env node
/**
 * feature-tracking setup: copy the logger templates and an empty tracking plan into an app's
 * tracking folder, or report what an upgrade of an existing copy would change.
 *
 *     node setup.mjs <app folder> [--into <folder inside the app>] [--yes] [--json]
 *
 * The app must be one runtime setup knows: Electron or Tauri (see `lib/runtimes.mjs`). The
 * tracking folder is `<app folder>/src/feature-tracking/` unless `--into` names another folder
 * inside the app. For Tauri, the Rust templates go to `<app folder>/src-tauri/src/feature_tracking/`
 * whatever `--into` says. The script compares each template file with the app's copy by its
 * version header (see `lib/copy-plan.mjs`) and prints what it would copy, upgrade and leave
 * alone. It writes only with `--yes`, and then only new and stale template files and a plan file
 * the tracking folder lacks.
 * With `--json`, stdout's first line is the report model as JSON and the summary follows it.
 * Exit codes: 0 done (with or without writing), 1 failure, 2 bad arguments or a project setup
 * cannot identify.
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { InputError } from './lib/args.mjs';
import { applyCopy, planCopy } from './lib/copy-plan.mjs';
import { detectRuntime } from './lib/runtimes.mjs';
import { parseSetupArgs, resolveAppFolder, resolveFixedFolder, resolveTrackingFolder, templatesFolder } from './lib/setup-args.mjs';

/** One full run. Returns `{ model, summary, json }`. Injectable env. */
export function main(argv, { env = process.env } = {}) {
  const args = parseSetupArgs(argv);
  const templates = templatesFolder(env);
  const app = resolveAppFolder(args.app);
  const folder = resolveTrackingFolder(app, args.into);
  const runtime = detectRuntime(app);
  const rustFolder = runtime.rust ? resolveFixedFolder(app, runtime.rust.into) : null;

  const groups = [{ folders: runtime.templates, into: folder }];
  if (rustFolder) groups.push({ folders: [runtime.rust.folder], into: rustFolder, strip: runtime.rust.folder });
  const copy = planCopy(templates, groups, folder);
  const pending = copy.files.some((f) => f.state === 'new' || f.state === 'stale') || copy.plan.state === 'new';
  const written = args.yes && pending ? applyCopy(copy) : [];

  const model = {
    runtime: runtime.id,
    app,
    folder,
    ...(rustFolder ? { rustFolder } : {}),
    files: copy.files.map(({ path: file, target, state, from, to, added, removed, reason }) => ({
      path: file,
      target: appRelative(app, target),
      state,
      from,
      to,
      ...(state === 'stale' ? { added, removed } : {}),
      ...(reason ? { reason } : {}),
    })),
    plan: { path: copy.plan.path, state: copy.plan.state },
    pending,
    wrote: written.length > 0,
    written,
  };
  return { model, summary: renderSummary(model, runtime.label, args.yes), json: args.json };
}

/** `target` relative to the app folder, with `/` between folders. */
function appRelative(app, target) {
  return path.relative(app, target).split(path.sep).join('/');
}

/** Each file is shown by where it lands, relative to the app folder. */
function describeFile(f) {
  switch (f.state) {
    case 'new':
      return `new        ${f.target} v${f.to}`;
    case 'current':
      return `current    ${f.target} v${f.to}`;
    case 'stale':
      return `stale      ${f.target} v${f.from} -> v${f.to}, +${f.added} -${f.removed} lines (an upgrade replaces the copy, including any edits made to it)`;
    case 'newer':
      return `newer      ${f.target} v${f.from}, newer than the skill's v${f.to}; left alone`;
    default:
      return `unrecognised ${f.target}: ${f.reason}; left alone`;
  }
}

function describePlan(plan, target) {
  if (plan.state === 'new') return `new        ${target} (the tracking plan, empty)`;
  if (plan.state === 'exists') return `exists     ${target} (the tracking plan; left alone)`;
  return `unrecognised ${target}: a symbolic link or junction, or not a file; left alone`;
}

/** The chat summary: what was found, what would change, and what was written. */
export function renderSummary(model, label, yes) {
  const lines = [
    `feature-tracking setup: ${label} project at ${model.app}`,
    `Tracking folder: ${appRelative(model.app, model.folder) || '.'}`,
    ...(model.rustFolder ? [`Rust folder: ${appRelative(model.app, model.rustFolder)}`] : []),
    '',
    ...model.files.map((f) => `  ${describeFile(f)}`),
    `  ${describePlan(model.plan, appRelative(model.app, path.join(model.folder, model.plan.path)))}`,
    '',
  ];
  if (!model.pending) {
    lines.push('The copy is up to date. Nothing to write.');
  } else if (yes) {
    const where = new Map(model.files.map((f) => [f.path, f.target]));
    where.set(model.plan.path, appRelative(model.app, path.join(model.folder, model.plan.path)));
    lines.push(`Wrote ${model.written.length} file(s): ${model.written.map((p) => where.get(p) ?? p).join(', ')}.`);
  } else {
    lines.push('Nothing written. Run again with --yes to copy the new files and upgrade the stale ones.');
  }
  return lines.join('\n');
}

const isCli = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isCli) {
  try {
    const { model, summary, json } = main(process.argv.slice(2));
    if (json) process.stdout.write(`${JSON.stringify(model)}\n`);
    process.stdout.write(`${summary}\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof InputError ? err.message : `feature-tracking setup failed: ${err.message}`}\n`);
    process.exitCode = err instanceof InputError ? 2 : 1;
  }
}
