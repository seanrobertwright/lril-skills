#!/usr/bin/env node
/**
 * shipping-report: collect merged PRs from GitHub, store them, analyze them, and write a dashboard.
 *
 *     node shipping-report.mjs             fetch from GitHub, then report
 *     node shipping-report.mjs --offline   report from the stored PRs without fetching
 *
 * Data lives in ~/.productivity/ (or $SHIPPING_REPORT_HOME): config.json, prs.jsonl, cursors.json
 * (how far each source has been read, so a run fetches only what is new), and one dashboard per
 * run in reports/. The chat summary goes to stdout; progress goes to stderr.
 * Exit codes: 0 done, 1 failure, 2 bad config or bad arguments.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { analyze } from './lib/analyze.mjs';
import { ConfigError, dataDir, loadConfig } from './lib/config.mjs';
import { fileStamp, today } from './lib/dates.mjs';
import { collect } from './lib/collect.mjs';
import { githubReader } from './lib/github.mjs';
import { renderHtml, renderMarkdown } from './lib/render.mjs';
import { readPrs } from './lib/store.mjs';

const USAGE = 'usage: node shipping-report.mjs [--offline]';

export function parseArgs(argv) {
  const opts = { offline: false };
  for (const arg of argv) {
    if (arg === '--offline') opts.offline = true;
    else throw new ConfigError([`unknown argument "${arg}" (${USAGE})`], 'command line');
  }
  return opts;
}

/** One full run. `run` is the gh runner and `nowMs` the clock, both injectable for tests. */
export function main(argv, { env = process.env, run, nowMs = Date.now(), log = (m) => process.stderr.write(`${m}\n`) } = {}) {
  const opts = parseArgs(argv);
  const dir = dataDir(env);
  const { config, file, created } = loadConfig(dir);
  if (created) log(`Created ${file} with default settings.`);
  const todayDate = today(config.timeZone, nowMs);

  if (!opts.offline) {
    log(`Searching GitHub for PRs merged since the last run (baseline ${config.baseline}), one month at a time...`);
    const { github } = collect({
      dir,
      readers: [githubReader({ config, todayDate, nowMs, backoff: { log }, ...(run ? { run } : {}) })],
    });
    log(`Fetched ${github.saved} new PRs; ${github.stored} stored.`);
  }

  const model = analyze({ prs: readPrs(dir), config, todayDate });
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
