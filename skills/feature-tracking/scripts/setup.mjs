#!/usr/bin/env node
/**
 * feature-tracking setup: copy the logger templates and an empty tracking plan into an app's
 * tracking folder, or report what an upgrade of an existing copy would change.
 *
 *     node setup.mjs <app folder> [--into <folder inside the app>] [--yes] [--json]
 *
 * The app must be one runtime setup knows (Electron for now). The tracking folder is
 * `<app folder>/src/feature-tracking/` unless `--into` names another folder inside the app. The
 * script compares each template file with the app's copy by its version header (see
 * `lib/copy-plan.mjs`) and prints what it would copy, upgrade and leave alone. It writes only
 * with `--yes`, and then only new and stale template files and a plan file the folder lacks.
 * With `--json`, stdout's first line is the report model as JSON and the summary follows it.
 * Exit codes: 0 done (with or without writing), 1 failure, 2 bad arguments or a project setup
 * cannot identify.
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { InputError } from './lib/args.mjs';
import { applyCopy, planCopy } from './lib/copy-plan.mjs';
import { detectRuntime } from './lib/runtimes.mjs';
import { parseSetupArgs, resolveAppFolder, resolveTrackingFolder, templatesFolder } from './lib/setup-args.mjs';

/** One full run. Returns `{ model, summary, json }`. Injectable env. */
export function main(argv, { env = process.env } = {}) {
  const args = parseSetupArgs(argv);
  const templates = templatesFolder(env);
  const app = resolveAppFolder(args.app);
  const folder = resolveTrackingFolder(app, args.into);
  const runtime = detectRuntime(app);

  const copy = planCopy(templates, runtime.templates, folder);
  const pending = copy.files.some((f) => f.state === 'new' || f.state === 'stale') || copy.plan.state === 'new';
  const written = args.yes && pending ? applyCopy(copy) : [];

  const model = {
    runtime: runtime.id,
    app,
    folder,
    files: copy.files.map(({ path: file, state, from, to, added, removed, reason }) => ({
      path: file,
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

function describeFile(f) {
  switch (f.state) {
    case 'new':
      return `new        ${f.path} v${f.to}`;
    case 'current':
      return `current    ${f.path} v${f.to}`;
    case 'stale':
      return `stale      ${f.path} v${f.from} -> v${f.to}, +${f.added} -${f.removed} lines (an upgrade replaces the copy, including any edits made to it)`;
    case 'newer':
      return `newer      ${f.path} v${f.from}, newer than the skill's v${f.to}; left alone`;
    default:
      return `unrecognised ${f.path}: ${f.reason}; left alone`;
  }
}

function describePlan(plan) {
  if (plan.state === 'new') return `new        ${plan.path} (the tracking plan, empty)`;
  if (plan.state === 'exists') return `exists     ${plan.path} (the tracking plan; left alone)`;
  return `unrecognised ${plan.path}: a symbolic link or junction, or not a file; left alone`;
}

/** The chat summary: what was found, what would change, and what was written. */
export function renderSummary(model, label, yes) {
  const lines = [
    `feature-tracking setup: ${label} project at ${model.app}`,
    `Tracking folder: ${path.relative(model.app, model.folder) || '.'}`,
    '',
    ...model.files.map((f) => `  ${describeFile(f)}`),
    `  ${describePlan(model.plan)}`,
    '',
  ];
  if (!model.pending) {
    lines.push('The copy is up to date. Nothing to write.');
  } else if (yes) {
    lines.push(`Wrote ${model.written.length} file(s): ${model.written.join(', ')}.`);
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
