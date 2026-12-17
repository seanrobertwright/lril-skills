#!/usr/bin/env node
/**
 * shipping-report: collect merged PRs from GitHub (with the quality detail and volume of any PR
 * not fetched before), the revert commits pushed straight to a branch, and the direct pushes to the
 * default branches of repos the user owns; store them, analyze them, and write a dashboard.
 *
 *     node shipping-report.mjs             fetch from GitHub, then report
 *     node shipping-report.mjs --offline   report from the stored PRs without fetching
 *     node shipping-report.mjs install-hook [--check | --dry-run] [--root <dir>]...
 *                                          install the Shipped-Via stamp hook and re-run its
 *                                          sweep (see install-hook.mjs); a report run never does
 *
 * Data lives in ~/.productivity/ (or $SHIPPING_REPORT_HOME): config.json, events.yaml (dated
 * events, shown as markers on every chart; see lib/events.mjs), prs.jsonl,
 * revert-commits.jsonl, direct-pushes.jsonl, cursors.json (how far each source has been read, so
 * a run fetches only what is new), and one dashboard per run in reports/. Archon's run history
 * (`archon workflow runs`, run from the current folder) and the Claude Code sessions are read
 * fresh on every run, offline included: Archon runs and sessions in Archon worktrees to infer each
 * PR's channel, Archon runs for token cost, and interactive sessions for hands-on hours. The chat summary goes to stdout;
 * progress goes to stderr. Exit codes: 0 done, 1 failure, 2 bad config or bad arguments.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { analyze } from './lib/analyze.mjs';
import { ArchonUnavailable, archonRunner, readArchonRuns } from './lib/archon.mjs';
import { ConfigError, dataDir, loadConfig } from './lib/config.mjs';
import { ARCHON_ADOPTED, loadEvents } from './lib/events.mjs';
import { fileStamp, today } from './lib/dates.mjs';
import { collect } from './lib/collect.mjs';
import { currentLogin, ghRunner, githubReader, withBackoff } from './lib/github.mjs';
import { pushesReader } from './lib/github-pushes.mjs';
import { addQuality, revertCommitsReader } from './lib/github-quality.mjs';
import { volumeReader } from './lib/github-volume.mjs';
import { renderHtml, renderMarkdown } from './lib/render.mjs';
import { runInstaller } from './install-hook.mjs';
import { PUSHES_FILE, readPrs, readRecords, readRevertCommits } from './lib/store.mjs';
import { projectsDir, readArchonTranscripts, readTranscriptActivity } from './lib/transcripts.mjs';

const USAGE = 'usage: node shipping-report.mjs [--offline] | install-hook [--check | --dry-run] [--root <dir>]...';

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
    run = ghRunner,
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
  // Read before any fetch, so a malformed events.yaml stops the run before it spends API calls.
  const events = loadEvents(dir);
  if (events.created) log(`Created ${events.file} with Archon adoption (${ARCHON_ADOPTED}) and an undated Software Factory entry.`);
  const todayDate = today(config.timeZone, nowMs);

  if (!opts.offline) {
    log(`Searching GitHub for PRs merged since the last run (baseline ${config.baseline}), one month at a time...`);
    const gh = withBackoff(run, { log });
    const login = currentLogin(gh);
    const { github, reverts, pushes } = collect({
      dir,
      readers: [
        githubReader({
          config,
          todayDate,
          nowMs,
          run,
          login,
          backoff: { log },
          // Quality detail for each new PR, read before its month is saved.
          enrich: (prs, readerGh) => addQuality({ prs, stored: [], run: readerGh, log }),
        }),
        // Volume for every stored PR that lacks it, including those stored before volume existed.
        volumeReader({ dir, config, run: gh, log }),
        revertCommitsReader({ config, todayDate, run: gh, login, log }),
        pushesReader({ config, nowMs, run: gh, log }),
      ],
    });
    log(
      `Fetched ${github.saved} new PRs; ${github.stored} stored. ${reverts.stored} revert commits stored. ` +
        `${pushes.saved} new direct pushes; ${pushes.stored} stored.`,
    );
  }

  log('Reading Archon runs and Claude Code sessions...');
  const { archonRuns, archonProblem } = archonHistory(archon, log);
  const transcripts = readArchonTranscripts(projects);
  const sessions = readTranscriptActivity(projects);

  const model = analyze({
    prs: readPrs(dir),
    commits: readRevertCommits(dir),
    pushes: readRecords(dir, PUSHES_FILE),
    config,
    events: events.events,
    todayDate,
    archonRuns,
    archonProblem,
    transcripts,
    sessions,
  });
  const reports = path.join(dir, 'reports');
  fs.mkdirSync(reports, { recursive: true });
  const htmlPath = path.join(reports, `shipping-report-${fileStamp(nowMs)}.html`);
  fs.writeFileSync(htmlPath, renderHtml(model));
  return { model, htmlPath, summary: renderMarkdown(model, htmlPath) };
}

const isCli = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isCli && process.argv[2] === 'install-hook') {
  process.exitCode = runInstaller(process.argv.slice(3), process.env, { usageExit: 2 });
} else if (isCli) {
  try {
    const { summary } = main(process.argv.slice(2));
    process.stdout.write(`${summary}\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof ConfigError ? err.message : `shipping-report failed: ${err.message}`}\n`);
    process.exitCode = err instanceof ConfigError ? 2 : 1;
  }
}
