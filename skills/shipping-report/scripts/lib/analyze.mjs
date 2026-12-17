/**
 * The analyzer: a pure function from a snapshot of stored PRs and revert commits plus the config
 * to a report model. It reads no files and no clock; `todayDate` is passed in.
 *
 * Report model:
 *   {
 *     range:  { from, to, timeZone },        // from = baseline, or the first counted merge if later
 *     totals: { mergedPrs, medianPrTimeHours, issueClosingPrs, noIssuePrs, medianLeadTimeHours,
 *               reopenedPrs, weeks, dropped: { 'excluded repo', 'fork sync', 'bad timestamp',
 *               'outside range' } },
 *     weeks:  [{ week, start, merged, medianPrTimeHours, issueClosingPrs, noIssuePrs,
 *                issueClosingShare, medianLeadTimeHours }],                      // every ISO week in range, oldest first
 *     prs:    [{ id, repo, number, title, url, mergedAt, mergedDate, week, prTimeHours, channel,
 *                issues: [{ repo, number, url, reopened }], noIssue, reopened, leadTimeHours,
 *                revertedBy, followUps, reviewRounds, failedChecks }],            // newest first
 *                // revertedBy: ids of revert PRs (owner/repo#N) and revert commits (owner/repo@sha)
 *     quality: { followUpDays, totals, weeks: [{ week, start, ...rates }], channels: [{ channel, ...rates }] },
 *   }
 *
 * Quality signals and their rates are defined in quality.mjs.
 *
 * PR time is PR opened to PR merged, in hours, for every PR. Lead time is the earliest linked
 * issue opened to PR merged, in hours, for issue-closing PRs only. A PR with no linked closing
 * issue is still counted as shipped and carries `noIssue: true`. `issueClosingShare` is the
 * fraction of a week's merged PRs that close an issue, or null for a week with none merged.
 * Weeks are ISO weeks of the merge's wall-clock date in the configured time zone.
 */

import { dateInZone, hoursBetween, isoWeek, isoWeekOfDate, parseTimestamp, weekRange, weekStart } from './dates.mjs';
import { exclusionReason } from './filters.mjs';
import { channelOf, qualityFlags, qualityRates } from './quality.mjs';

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

export function analyze({ prs, commits = [], config, todayDate }) {
  const { timeZone, baseline } = config;
  const dropped = { 'excluded repo': 0, 'fork sync': 0, 'bad timestamp': 0, 'outside range': 0 };
  const counted = [];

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
    const mergedDate = dateInZone(merged, timeZone);
    if (mergedDate < baseline || mergedDate > todayDate) {
      dropped['outside range'] += 1;
      continue;
    }
    counted.push({
      id: pr.id,
      repo: pr.repo,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      mergedAt: pr.mergedAt,
      mergedMs: merged,
      mergedDate,
      week: isoWeek(merged, timeZone),
      prTimeHours: hoursBetween(created, merged),
      channel: channelOf(pr),
      quality: pr.quality ?? null,
      ...linkage(pr.closingIssues, merged),
    });
  }

  counted.sort((a, b) => b.mergedMs - a.mergedMs || a.id.localeCompare(b.id));
  const firstMerge = counted.length ? counted[counted.length - 1].mergedDate : null;
  const from = firstMerge && firstMerge > baseline ? firstMerge : baseline;

  const flags = qualityFlags(
    counted,
    commits.filter((c) => !exclusionReason(c, config)),
  );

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
          };
        });

  const rows = counted.map(({ mergedMs, quality, ...rest }) => ({ ...rest, ...flags.get(rest.id) }));

  return {
    range: { from, to: todayDate, timeZone },
    totals: {
      mergedPrs: counted.length,
      medianPrTimeHours: median(counted.map((pr) => pr.prTimeHours)),
      ...linkageSummary(counted),
      reopenedPrs: counted.filter((pr) => pr.reopened).length,
      weeks: weeks.length,
      dropped,
    },
    weeks,
    prs: rows,
    quality: qualityRates(rows, weeks),
  };
}
