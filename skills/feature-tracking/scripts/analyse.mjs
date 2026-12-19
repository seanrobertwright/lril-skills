#!/usr/bin/env node
/**
 * feature-tracking analyse: read the run files in an app's inbox and its tracking plan, and write
 * a self-contained HTML report of each feature's measures and verdict.
 *
 *     node analyse.mjs <app id> --plan <plan file> [--from <folder>] [--window <weeks>]
 *       [--until <YYYY-MM-DD>] [--json]
 *
 * The report covers the trailing `--window` ISO weeks (default 8) ending with the UTC day
 * `--until` (default today, UTC).
 * The inbox is `~/.feature-tracking/<app id>/inbox/` (or `$FEATURE_TRACKING_HOME/<app id>/inbox/`)
 * unless `--from` names another folder. The report is always written to the app's own
 * `reports/` folder, `~/.feature-tracking/<app id>/reports/`. Qualitative notes come from
 * `~/.feature-tracking/<app id>/notes.md` when it exists. The chat summary goes to stdout;
 * with `--json`, stdout's first line is the report model as JSON and the summary follows it.
 * Exit codes: 0 done, 1 failure, 2 bad arguments, a bad plan or a Node without type stripping.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { InputError, dataHome, parseArgs, resolveInbox, resolvePlanFile } from './lib/args.mjs';
import { fileStamp, utcDayStart } from './lib/dates.mjs';
import { buildModel } from './lib/model.mjs';
import { notesPath, readNotes } from './lib/notes.mjs';
import { loadPlan, requireTypeStripping } from './lib/plan.mjs';
import { readInbox } from './lib/records.mjs';
import { renderHtml, renderMarkdown } from './lib/render.mjs';

/** One full run. Returns `{ model, htmlPath, summary, json }`. Injectable env and clock. */
export async function main(argv, { env = process.env, nowMs = Date.now() } = {}) {
  requireTypeStripping('analyse');
  const args = parseArgs(argv);
  const home = dataHome(env);
  const planFile = resolvePlanFile(args);
  const folder = resolveInbox(args, home);
  const plan = await loadPlan(planFile);
  const inbox = readInbox(folder);

  const reports = path.join(home, args.app, 'reports');
  fs.mkdirSync(reports, { recursive: true });
  const htmlPath = path.join(reports, `feature-tracking-${fileStamp(nowMs)}.html`);
  const untilMs = args.untilMs ?? utcDayStart(nowMs);
  const notesFile = notesPath(home, args.app);
  const notes = { file: notesFile, ...readNotes(notesFile) };
  const model = { ...buildModel({ app: args.app, plan, inbox, folder, nowMs, weeks: args.weeks, untilMs, notes }), htmlPath };
  fs.writeFileSync(htmlPath, renderHtml(model));
  return { model, htmlPath, summary: renderMarkdown(model, htmlPath), json: args.json };
}

const isCli = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isCli) {
  try {
    const { model, summary, json } = await main(process.argv.slice(2));
    if (json) process.stdout.write(`${JSON.stringify(model)}\n`);
    process.stdout.write(`${summary}\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof InputError ? err.message : `feature-tracking analyse failed: ${err.message}`}\n`);
    process.exitCode = err instanceof InputError ? 2 : 1;
  }
}
