#!/usr/bin/env node
/**
 * shipping-report: collect merged PRs from GitHub, store them, analyze them, and write a dashboard.
 *
 *     node shipping-report.mjs             fetch from GitHub, then report
 *     node shipping-report.mjs --offline   report from the stored PRs without fetching
 *
 * Data lives in ~/.productivity/ (or $SHIPPING_REPORT_HOME): config.json, prs.jsonl, and one
 * dashboard per run in reports/. Archon's run history (`archon workflow runs`, run from the
 * current folder) and Claude Code sessions in Archon worktrees are read fresh on every run,
 * offline included, to infer each PR's channel. The chat summary goes to stdout; progress goes
 * to stderr. Exit codes: 0 done, 1 failure, 2 bad config or bad arguments.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { analyze } from './lib/analyze.mjs';
import { ArchonUnavailable, archonRunner, readArchonRuns } from './lib/archon.mjs';
import { ConfigError, dataDir, loadConfig } from './lib/config.mjs';
import { fileStamp, today } from './lib/dates.mjs';
import { fetchMergedPrs } from './lib/github.mjs';
import { renderHtml, renderMarkdown } from './lib/render.mjs';
import { readPrs, savePrs } from './lib/store.mjs';
import { projectsDir, readArchonTranscripts } from './lib/transcripts.mjs';

const USAGE = 'usage: node shipping-report.mjs [--offline]';

export function parseArgs(argv) {
  const opts = { offline: false };
  for (const arg of argv) {
    if (arg === '--offline') opts.offline = true;
    else throw new ConfigError([`unknown argument "${arg}" (${USAGE})`], 'command line');
  }
  return opts;
}

/** Archon's runs, or the reason they could not be read. A missing Archon does not stop the run. */
function archonHistory(archon, log) {
  try {
    return { archonRuns: readArchonRuns({ run: archon }), archonProblem: null };
  } catch (err) {
    if (!(err instanceof ArchonUnavailable)) throw err;
    log(`Archon runs not read: ${err.message}. Channels are inferred without them.`);
    return { archonRuns: [], archonProblem: err.message };
  }
}

/**
 * One full run. Injectable for tests: `run` (the gh runner), `archon` (the archon runner),
 * `projects` (the Claude Code projects folder) and `nowMs` (the clock).
 */
export function main(
  argv,
  {
    env = process.env,
    run,
    archon = archonRunner(process.cwd()),
    projects = projectsDir(env),
    nowMs = Date.now(),
    log = (m) => process.stderr.write(`${m}\n`),
  } = {},
) {
  const opts = parseArgs(argv);
  const dir = dataDir(env);
  const { config, file, created } = loadConfig(dir);
  if (created) log(`Created ${file} with default settings.`);
  const todayDate = today(config.timeZone, nowMs);

  if (!opts.offline) {
    log(`Searching GitHub for merged PRs from ${config.baseline} to ${todayDate}, one month at a time...`);
    const fetched = fetchMergedPrs({ config, todayDate, ...(run ? { run } : {}) });
    savePrs(dir, fetched.prs);
    log(`Found ${fetched.prs.length} PRs across ${fetched.queries.length} date ranges.`);
  }

  log('Reading Archon runs and Claude Code sessions in Archon worktrees...');
  const { archonRuns, archonProblem } = archonHistory(archon, log);
  const transcripts = readArchonTranscripts(projects);

  const model = analyze({ prs: readPrs(dir), config, todayDate, archonRuns, archonProblem, transcripts });
  const reports = path.join(dir, 'reports');
  fs.mkdirSync(reports, { recursive: true });
  const htmlPath = path.join(reports, `shipping-report-${fileStamp(nowMs)}.html`);
  fs.writeFileSync(htmlPath, renderHtml(model));
  return { model, htmlPath, summary: renderMarkdown(model, htmlPath) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { summary } = main(process.argv.slice(2));
    process.stdout.write(`${summary}\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof ConfigError ? err.message : `shipping-report failed: ${err.message}`}\n`);
    process.exitCode = err instanceof ConfigError ? 2 : 1;
  }
}
