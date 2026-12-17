/**
 * The analyzer: a pure function from a snapshot of stored PRs, revert commits, Archon runs and
 * Claude Code transcripts, plus the config, to a report model. It reads no files and no clock;
 * `todayDate` is passed in.
 *
 * Report model:
 *   {
 *     range:  { from, to, timeZone },        // from = baseline, or the first counted merge if later
 *     events: [{ name, date, week, channel }],  // dated events from events.yaml in the range, oldest first
 *     totals: { mergedPrs, medianPrTimeHours, issueClosingPrs, noIssuePrs, medianLeadTimeHours,
 *               reopenedPrs, byChannel, stampedByChannel, stampedPrs, humanTouchUps, weeks, dropped: { 'excluded repo', 'fork sync',
 *               'bad timestamp', 'outside range' } },
 *     weeks:  [{ week, start, merged, medianPrTimeHours, issueClosingPrs, noIssuePrs,
 *                issueClosingShare, medianLeadTimeHours, byChannel, stampedByChannel }],   // every ISO week in range, oldest first
 *     archon: { available, problem, matchRate: { repos: [{ repo, completedRuns, matchedRuns, rate }],
 *               total: { completedRuns, matchedRuns, rate } } },
 *     prs:    [{ id, repo, number, title, url, mergedAt, mergedDate, week, prTimeHours,
 *                issues: [{ repo, number, url, reopened }], noIssue, reopened, leadTimeHours,
 *                channel, inferredFrom, confidence, launchedFrom, humanTouchUps,
 *                revertedBy, followUps, reviewRounds, failedChecks,
 *                volume: { commits, additions, deletions, files, excludedFiles } | null }],  // newest first
 *                // revertedBy: ids of revert PRs (owner/repo#N) and revert commits (owner/repo@sha)
 *     lineCounts: { exclude: [glob], measuredPrs },   // the globs in effect; PRs with a volume
 *     quality: { followUpDays, totals, weeks: [{ week, start, ...rates }], channels: [{ channel, ...rates }] },
 *     pushes: { total, weeks, repos, recent, dropped },   // direct pushes, see pushes.mjs
 *     effort: { gapMinutes, handsOnHours, sessions, channels, total, archon },  // see effort.mjs
 *     comparison: { since, from, to, weeks: [week], handsOnHours,  // see comparisonOf; from and to
 *                                                                   // are null when weeks is empty
 *                   channels: [{ channel, ...figures }], total: { ...figures } },
 *       // figures: merged, stamped, perWeek, medianPrTimeHours, medianLeadTimeHours,
 *       //          issueClosingShare, the RATE_FIELDS rates, prsPerHandsOnHour, tokensPerPr
 *       // channels: those with a merged PR in the period, in CHANNELS order
 *     factory: { configured, runs, mergedPrs, stampedPrs },  // runs: Archon runs in range the
 *       // factory matcher (factory.mjs) matches; no runs and no merged PRs is "no runs yet"
 *   }
 *
 * Quality signals and their rates are defined in quality.mjs. Volume, with files matching the
 * config's `lineCountExclude` globs left out of line and file counts, is defined in volume.mjs.
 * Direct pushes (`pushes` in, unreviewed shipping) feed only `pushes` out and no PR metric.
 * Hands-on hours, leverage and cost are defined in effort.mjs; `sessions` is the transcript
 * reader's readTranscriptActivity output.
 *
 * PR time is PR opened to PR merged, in hours, for every PR. Lead time is the earliest linked
 * issue opened to PR merged, in hours, for issue-closing PRs only. A PR with no linked closing
 * issue is still counted as shipped and carries `noIssue: true`. `issueClosingShare` is the
 * fraction of a week's merged PRs that close an issue, or null for a week with none merged.
 * Weeks are ISO weeks of the merge's wall-clock date in the configured time zone.
 *
 * `byChannel` counts PRs under every channel in CHANNELS, zero included, and `stampedByChannel`
 * how many of those carry a stamp; the rest are inferred. `humanTouchUps` sums, per channel, the
 * PRs' touch-ups.
 *
 * A PR whose commits carry a `Shipped-Via:` trailer naming a known channel is stamped (see
 * stampedChannel): its channel is the highest-priority one among its commits (factory > archon >
 * cloud > quay > terminal), with `confidence: 'stamped'`, `inferredFrom: 'Shipped-Via trailer'`
 * and `launchedFrom` from the `Shipped-Launched-From:` trailer of a commit stamped with that
 * channel (null when none). On a factory, archon or cloud PR, each commit stamped terminal or quay
 * is one human touch-up. Any other PR's channel is inferred (see inferChannel), with
 * `confidence: 'inferred'`, `launchedFrom: null` and no touch-ups.
 */

import { dateInZone, hoursBetween, isoWeek, isoWeekOfDate, parseTimestamp, weekRange, weekStart } from './dates.mjs';
import { archonWorktreeRepo } from './archon.mjs';
import { effortOf } from './effort.mjs';
import { factoryConfigured, factoryMatcher } from './factory.mjs';
import { exclusionReason, inReportRange, runCounts } from './filters.mjs';
import { ARCHON_ADOPTED } from './events.mjs';
import { DEFAULT_LINE_COUNT_EXCLUDE } from './globs.mjs';
import { directPushes } from './pushes.mjs';
import { CHANNELS, channelOf, qualityFlags, qualityRates, RATE_FIELDS } from './quality.mjs';
import { volumeCounter } from './volume.mjs';

/** Issue-linkage aggregates for a set of counted PRs; shared by each week and the totals. */
function linkageSummary(prs) {
  const issueClosingPrs = prs.filter((pr) => !pr.noIssue).length;
  return {
    issueClosingPrs,
    noIssuePrs: prs.length - issueClosingPrs,
    medianLeadTimeHours: median(prs.map((pr) => pr.leadTimeHours).filter((h) => h !== null)),
  };
}

export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Every channel, highest priority first. `local` is only for inferred past PRs, where terminal
 * and Quay work cannot be told apart.
 */
export { CHANNELS };

/** How a PR's channel was decided: from its `Shipped-Via` stamps, or inferred from past evidence. */
export const Confidence = Object.freeze({ STAMPED: 'stamped', INFERRED: 'inferred' });

/** Per channel, the sum of `value(pr)` over the PRs in it; every channel present, zero included. */
function channelSums(prs, value) {
  const counts = Object.fromEntries(CHANNELS.map((c) => [c, 0]));
  for (const pr of prs) counts[pr.channel] += value(pr);
  return counts;
}

function channelCounts(prs) {
  return channelSums(prs, () => 1);
}

/** Per channel, how many of its PRs carry a `Shipped-Via` stamp; the rest are inferred. */
function stampedCounts(prs) {
  return channelSums(prs, (pr) => (pr.confidence === Confidence.STAMPED ? 1 : 0));
}

const CLOUD_SESSION_RE = /^(?:https?:\/\/)?claude\.ai\/code\//i;

/** True when any commit carries a `Claude-Session: claude.ai/code/...` trailer. */
function hasCloudSession(pr) {
  return (pr.commits ?? []).some((commit) =>
    (commit.trailers ?? []).some(
      (t) => t.key.toLowerCase() === 'claude-session' && CLOUD_SESSION_RE.test(String(t.value).trim()),
    ),
  );
}

const IMPLEMENT_RE = /(?:^|[:/-])implement$/;
const ISSUE_BRANCH_RE = /^feat\/issue-(\d+)$/;

/** An Archon implement workflow, such as `owner/lril-sdlc:implement` or `archon-implement`. */
export function isImplementRun(run) {
  return IMPLEMENT_RE.test(run.workflow ?? '');
}

/** A completed run with a repo, the only kind of run that can be placed against a PR. */
function isCompletedRunWithRepo(run) {
  return run.status === 'completed' && Boolean(run.repo);
}

/** A completed implement run with a repo: the runs the match rate counts. */
function isCompletedImplementRun(run) {
  return isCompletedRunWithRepo(run) && isImplementRun(run);
}

/**
 * A completed implement or factory run with a repo that names a ticket, the only kind of run
 * that can match a PR.
 */
function isMatchableRun(run, isFactory) {
  return isCompletedRunWithRepo(run) && (isImplementRun(run) || isFactory(run)) && Number.isInteger(run.ticket);
}

/** A repo name compared case-insensitively, as GitHub does. */
const repoKey = (repo) => String(repo).toLowerCase();

/** A lookup key for a ref (branch or ticket) within a repo. */
const repoRefKey = (repo, ref) => `${repoKey(repo)}\n${ref}`;

/** `repo + branch` keys for every branch a transcript in an Archon worktree was on. */
function archonTranscriptBranches(transcripts) {
  const keys = new Set();
  for (const t of transcripts) {
    const repo = archonWorktreeRepo(t.cwd);
    if (!repo) continue;
    for (const branch of t.branches ?? []) keys.add(repoRefKey(repo, branch));
  }
  return keys;
}

/** Matchable runs by `repo + ticket`, each with its start time and whether it is a factory run. */
function runsByTicket(archonRuns, isFactory) {
  const index = new Map();
  for (const run of archonRuns) {
    if (!isMatchableRun(run, isFactory)) continue;
    const startedMs = parseTimestamp(run.startedAt);
    if (startedMs === null) continue;
    const k = repoRefKey(run.repo, run.ticket);
    if (!index.has(k)) index.set(k, []);
    index.get(k).push({ id: run.id, startedMs, factory: isFactory(run) });
  }
  return index;
}

/** The issue numbers a PR is for: issues in its own repo it closes, and a `feat/issue-N` head. */
function prTickets(pr) {
  const repo = repoKey(pr.repo);
  const tickets = new Set(
    (pr.closingIssues ?? []).filter((i) => repoKey(i.repo) === repo).map((i) => i.number),
  );
  const branch = ISSUE_BRANCH_RE.exec(pr.headRef ?? '');
  if (branch) tickets.add(Number(branch[1]));
  return tickets;
}

/** The runs (`{ id, factory }`) that match a PR by repo and ticket and started before it merged. */
function matchingRuns(pr, mergedMs, runIndex) {
  const runs = [];
  for (const ticket of prTickets(pr)) {
    for (const run of runIndex.get(repoRefKey(pr.repo, ticket)) ?? []) {
      if (run.startedMs <= mergedMs) runs.push(run);
    }
  }
  return runs;
}

/**
 * The share of completed Archon implement runs matched to a counted merged PR, per repo and in
 * total. Counts runs that started from the baseline to today in the configured zone, outside
 * excluded repos. A run with no repo or no readable start time cannot be placed and is skipped.
 */
function archonMatchRate(archonRuns, matchedIds, config, todayDate) {
  const repos = new Map();
  for (const run of archonRuns) {
    if (!isCompletedImplementRun(run) || !runCounts(run, config, todayDate)) continue;
    const k = repoKey(run.repo);
    if (!repos.has(k)) repos.set(k, { repo: run.repo, completedRuns: 0, matchedRuns: 0 });
    const row = repos.get(k);
    row.completedRuns += 1;
    if (matchedIds.has(run.id)) row.matchedRuns += 1;
  }
  const withRate = (row) => ({ ...row, rate: row.completedRuns ? row.matchedRuns / row.completedRuns : null });
  const rows = [...repos.values()].sort((a, b) => b.completedRuns - a.completedRuns || a.repo.localeCompare(b.repo));
  const total = rows.reduce(
    (sum, row) => ({ completedRuns: sum.completedRuns + row.completedRuns, matchedRuns: sum.matchedRuns + row.matchedRuns }),
    { completedRuns: 0, matchedRuns: 0 },
  );
  return { repos: rows.map(withRate), total: withRate(total) };
}

/** Channels a `Shipped-Via` trailer may name, highest priority first; `local` is never stamped. */
const STAMPED_CHANNELS = CHANNELS.filter((c) => c !== 'local');

/** The values of every `key` trailer on a commit, compared case-insensitively, trimmed. */
function trailerValues(commit, key) {
  return (commit.trailers ?? [])
    .filter((t) => String(t.key).toLowerCase() === key)
    .map((t) => String(t.value).trim().toLowerCase());
}

/** Agent channels: a terminal or Quay commit on a PR in one of these is a human touch-up. */
const AGENT_CHANNELS = new Set(['factory', 'archon', 'cloud']);
const HUMAN_CHANNELS = new Set(['quay', 'terminal']);

/** The highest-priority known channel among `values`, or undefined. */
function topChannel(values) {
  const set = new Set(values);
  return STAMPED_CHANNELS.find((c) => set.has(c));
}

/**
 * The channel a PR's `Shipped-Via` trailers stamp it with: the highest-priority stamped channel
 * among its commits, or null when no commit carries a trailer naming a known channel.
 * Also gives `launchedFrom` and `humanTouchUps` (see the model notes at the top).
 */
function stampedChannel(pr) {
  const stamps = (pr.commits ?? []).map((c) => ({
    via: trailerValues(c, 'shipped-via'),
    launchedFrom: trailerValues(c, 'shipped-launched-from'),
  }));
  const channel = topChannel(stamps.flatMap((s) => s.via));
  if (!channel) return null;
  const humanTouchUps = AGENT_CHANNELS.has(channel)
    ? stamps.filter((s) => HUMAN_CHANNELS.has(topChannel(s.via))).length
    : 0;
  const launchedFrom =
    stamps
      .filter((s) => s.via.includes(channel))
      .flatMap((s) => s.launchedFrom)
      .find((v) => v !== '') ?? null;
  return { channel, inferredFrom: 'Shipped-Via trailer', confidence: Confidence.STAMPED, launchedFrom, humanTouchUps };
}

/**
 * The channel an unstamped PR is inferred to come from, in the same shape stampedChannel gives,
 * with `confidence: 'inferred'`, no `launchedFrom` and no touch-ups.
 */
function inferChannel(pr, matchedRuns, evidence) {
  return { ...inferredSource(pr, matchedRuns, evidence), confidence: Confidence.INFERRED, launchedFrom: null, humanTouchUps: 0 };
}

/**
 * An unstamped PR's channel and what it was inferred from, by the first rule that applies:
 *   0. a factory run in the PR's repo matched its ticket  -> factory
 *   1. an Archon run in the PR's repo matched its ticket   -> archon
 *   2. an Archon-worktree transcript was on the PR's head  -> archon
 *   3. a `Claude-Session: claude.ai/code/...` trailer      -> cloud
 *   4. otherwise                                           -> local (terminal or Quay)
 */
function inferredSource(pr, matchedRuns, { transcriptBranches }) {
  if (matchedRuns.some((run) => run.factory)) return { channel: 'factory', inferredFrom: 'factory run' };
  if (matchedRuns.length) return { channel: 'archon', inferredFrom: 'archon run' };
  if (pr.headRef && transcriptBranches.has(repoRefKey(pr.repo, pr.headRef))) {
    return { channel: 'archon', inferredFrom: 'archon transcript' };
  }
  if (hasCloudSession(pr)) return { channel: 'cloud', inferredFrom: 'cloud trailer' };
  return { channel: 'local', inferredFrom: 'no signal' };
}

/**
 * The issues a PR closes, each marked `reopened` when it was reopened after the PR merged, and
 * the PR's lead time: from the earliest linked issue opened to the PR
 * merged. An issue opened after the merge, or with an unreadable timestamp, gives no lead time.
 */
function linkage(closingIssues, mergedMs) {
  const linked = Array.isArray(closingIssues) ? closingIssues : [];
  const issues = linked.map((issue) => {
    const reopenedMs = parseTimestamp(issue.reopenedAt);
    return {
      repo: issue.repo,
      number: issue.number,
      url: issue.url,
      reopened: reopenedMs !== null && reopenedMs > mergedMs,
    };
  });
  const opened = linked
    .map((issue) => parseTimestamp(issue.createdAt))
    .filter((ms) => ms !== null && ms <= mergedMs);
  return {
    issues,
    noIssue: issues.length === 0,
    reopened: issues.some((issue) => issue.reopened),
    leadTimeHours: opened.length ? hoursBetween(Math.min(...opened), mergedMs) : null,
  };
}

/**
 * The dated events whose date falls in the chart range, oldest first, each with its ISO week.
 * An undated event is left out until it is given a date.
 */
function datedEvents(events, from, to) {
  return events
    .filter((e) => e.date !== null && e.date >= from && e.date <= to)
    .map((e) => ({ name: e.name, date: e.date, week: isoWeekOfDate(e.date), channel: e.channel ?? null }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

/**
 * The same-period comparison: every channel measured over the same weeks, the whole ISO weeks
 * that start on or after Archon was adopted (the `archon` entry's date in events.yaml, or
 * ARCHON_ADOPTED when it has none). The week Archon arrived in is left out, because part of it
 * came before. See the model notes at the top for the shape. `effortInputs` are effortOf's
 * inputs besides the PRs and weeks.
 */
function comparisonOf({ rows, weeks, events, effortInputs }) {
  const { config, todayDate } = effortInputs;
  const since = events.find((e) => e.channel === 'archon' && e.date !== null)?.date ?? ARCHON_ADOPTED;
  const periodWeeks = weeks.filter((w) => w.start >= since);
  const inPeriod = new Set(periodWeeks.map((w) => w.week));
  const periodRows = rows.filter((r) => inPeriod.has(r.week));
  const periodConfig = { ...config, baseline: periodWeeks.length ? periodWeeks[0].start : since };
  const effort = effortOf({ ...effortInputs, prs: periodRows, config: periodConfig });
  const quality = qualityRates(periodRows, []);
  const figures = (prs, rates, leverage) => {
    const linkage = linkageSummary(prs);
    return {
      merged: prs.length,
      stamped: prs.filter((pr) => pr.confidence === Confidence.STAMPED).length,
      perWeek: periodWeeks.length ? prs.length / periodWeeks.length : null,
      medianPrTimeHours: median(prs.map((pr) => pr.prTimeHours)),
      medianLeadTimeHours: linkage.medianLeadTimeHours,
      issueClosingShare: prs.length ? linkage.issueClosingPrs / prs.length : null,
      ...Object.fromEntries(RATE_FIELDS.map(({ key }) => [key, rates[key]])),
      prsPerHandsOnHour: leverage.prsPerHandsOnHour,
      tokensPerPr: leverage.tokensPerPr,
    };
  };
  const channels = quality.channels.map((rates) => {
    const prs = periodRows.filter((r) => r.channel === rates.channel);
    const leverage = effort.channels.find((c) => c.channel === rates.channel);
    return { channel: rates.channel, ...figures(prs, rates, leverage) };
  });
  return {
    since,
    from: periodWeeks.length ? periodWeeks[0].start : null,
    to: periodWeeks.length ? todayDate : null,
    weeks: periodWeeks.map((w) => w.week),
    handsOnHours: effort.handsOnHours,
    channels,
    total: figures(periodRows, quality.totals, effort.total),
  };
}

export function analyze({
  prs,
  commits = [],
  pushes = [],
  config,
  events = [],
  todayDate,
  archonRuns = [],
  archonProblem = null,
  transcripts = [],
  sessions = [],
}) {
  const evidence = { transcriptBranches: archonTranscriptBranches(transcripts) };
  const isFactory = factoryMatcher(config);
  const runIndex = runsByTicket(archonRuns, isFactory);
  // The config loader fills in the default list; a hand-built config may leave it out.
  const lineCountExclude = config.lineCountExclude ?? DEFAULT_LINE_COUNT_EXCLUDE;
  const volumeOf = volumeCounter(lineCountExclude);
  const { timeZone, baseline } = config;
  const dropped = { 'excluded repo': 0, 'fork sync': 0, 'bad timestamp': 0, 'outside range': 0 };
  const counted = [];
  const matchedIds = new Set();

  for (const pr of prs) {
    const reason = exclusionReason(pr, config);
    if (reason) {
      dropped[reason] += 1;
      continue;
    }
    const created = parseTimestamp(pr.createdAt);
    const merged = parseTimestamp(pr.mergedAt);
    if (created === null || merged === null || merged < created) {
      dropped['bad timestamp'] += 1;
      continue;
    }
    if (!inReportRange(merged, config, todayDate)) {
      dropped['outside range'] += 1;
      continue;
    }
    const matchedRuns = matchingRuns(pr, merged, runIndex);
    for (const run of matchedRuns) matchedIds.add(run.id);
    counted.push({
      id: pr.id,
      repo: pr.repo,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      mergedAt: pr.mergedAt,
      mergedMs: merged,
      mergedDate: dateInZone(merged, timeZone),
      week: isoWeek(merged, timeZone),
      prTimeHours: hoursBetween(created, merged),
      channel: channelOf(pr),
      quality: pr.quality ?? null,
      volume: volumeOf(pr),
      ...linkage(pr.closingIssues, merged),
      ...(stampedChannel(pr) ?? inferChannel(pr, matchedRuns, evidence)),
    });
  }

  counted.sort((a, b) => b.mergedMs - a.mergedMs || a.id.localeCompare(b.id));
  const firstMerge = counted.length ? counted[counted.length - 1].mergedDate : null;
  const from = firstMerge && firstMerge > baseline ? firstMerge : baseline;

  const flags = qualityFlags(
    counted,
    commits.filter((c) => !exclusionReason(c, config)),
  );

  const stampedByChannel = stampedCounts(counted);

  const byWeek = new Map();
  for (const pr of counted) {
    if (!byWeek.has(pr.week)) byWeek.set(pr.week, []);
    byWeek.get(pr.week).push(pr);
  }
  const weeks =
    from > todayDate
      ? []
      : weekRange(isoWeekOfDate(from), isoWeekOfDate(todayDate)).map((week) => {
          const weekPrs = byWeek.get(week) ?? [];
          const linkage = linkageSummary(weekPrs);
          return {
            week,
            start: weekStart(week),
            merged: weekPrs.length,
            medianPrTimeHours: median(weekPrs.map((pr) => pr.prTimeHours)),
            issueClosingPrs: linkage.issueClosingPrs,
            noIssuePrs: linkage.noIssuePrs,
            issueClosingShare: weekPrs.length ? linkage.issueClosingPrs / weekPrs.length : null,
            medianLeadTimeHours: linkage.medianLeadTimeHours,
            byChannel: channelCounts(weekPrs),
            stampedByChannel: stampedCounts(weekPrs),
          };
        });

  const mergeCommits = new Set(
    counted.map((pr) => String(pr.quality?.mergeCommit ?? '').toLowerCase()).filter(Boolean),
  );
  const pushBucket = directPushes({ pushes, config, mergeCommits, range: { from, to: todayDate }, weeks });

  const rows = counted.map(({ mergedMs, quality, ...rest }) => ({ ...rest, ...flags.get(rest.id) }));
  const effortInputs = { sessions, archonRuns, archonProblem, config, todayDate, isFactory };
  const comparison = comparisonOf({ rows, weeks, events, effortInputs });

  return {
    range: { from, to: todayDate, timeZone },
    events: datedEvents(events, from, todayDate),
    totals: {
      mergedPrs: counted.length,
      medianPrTimeHours: median(counted.map((pr) => pr.prTimeHours)),
      ...linkageSummary(counted),
      reopenedPrs: counted.filter((pr) => pr.reopened).length,
      byChannel: channelCounts(counted),
      stampedByChannel,
      stampedPrs: Object.values(stampedByChannel).reduce((sum, n) => sum + n, 0),
      humanTouchUps: channelSums(counted, (pr) => pr.humanTouchUps),
      weeks: weeks.length,
      dropped,
    },
    weeks,
    archon: {
      available: archonProblem === null,
      problem: archonProblem,
      matchRate: archonMatchRate(archonProblem === null ? archonRuns : [], matchedIds, config, todayDate),
    },
    prs: rows,
    lineCounts: { exclude: lineCountExclude, measuredPrs: rows.filter((pr) => pr.volume !== null).length },
    quality: qualityRates(rows, weeks),
    pushes: pushBucket,
    effort: effortOf({ ...effortInputs, prs: rows, weeks }),
    comparison,
    factory: {
      configured: factoryConfigured(config),
      runs: archonRuns.filter((run) => isFactory(run) && runCounts(run, config, todayDate)).length,
      mergedPrs: channelCounts(counted).factory,
      stampedPrs: stampedByChannel.factory,
    },
  };
}
