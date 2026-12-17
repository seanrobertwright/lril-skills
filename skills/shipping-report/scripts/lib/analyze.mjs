/**
 * The analyzer: a pure function from a snapshot of stored PRs and revert commits plus the config
 * to a report model. It reads no files and no clock; `todayDate` is passed in.
 *
 * Report model:
 *   {
 *     range:  { from, to, timeZone },        // from = baseline, or the first counted merge if later
 *     totals: { mergedPrs, medianPrTimeHours, weeks, dropped: { 'excluded repo', 'fork sync',
 *               'bad timestamp', 'outside range' } },
 *     weeks:  [{ week, start, merged, medianPrTimeHours }],   // every ISO week in range, oldest first
 *     prs:    [{ id, repo, number, title, url, mergedAt, mergedDate, week, prTimeHours, channel,
 *               revertedBy, followUps, reviewRounds, failedChecks }],  // newest first
 *               // revertedBy: ids of revert PRs (owner/repo#N) and revert commits (owner/repo@sha)
 *     quality: { followUpDays, totals, weeks: [{ week, start, ...rates }], channels: [{ channel, ...rates }] },
 *   }
 *
 * Quality signals and their rates are defined in quality.mjs.
 *
 * PR time is PR opened to PR merged, in hours. Weeks are ISO weeks of the merge's wall-clock date
 * in the configured time zone.
 */

import { dateInZone, hoursBetween, isoWeek, isoWeekOfDate, parseTimestamp, weekRange, weekStart } from './dates.mjs';
import { exclusionReason } from './filters.mjs';
import { channelOf, qualityFlags, qualityRates } from './quality.mjs';

export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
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
    byWeek.get(pr.week).push(pr.prTimeHours);
  }
  const weeks =
    from > todayDate
      ? []
      : weekRange(isoWeekOfDate(from), isoWeekOfDate(todayDate)).map((week) => {
          const times = byWeek.get(week) ?? [];
          return { week, start: weekStart(week), merged: times.length, medianPrTimeHours: median(times) };
        });

  const rows = counted.map(({ mergedMs, quality, ...rest }) => ({ ...rest, ...flags.get(rest.id) }));

  return {
    range: { from, to: todayDate, timeZone },
    totals: {
      mergedPrs: counted.length,
      medianPrTimeHours: median(counted.map((pr) => pr.prTimeHours)),
      weeks: weeks.length,
      dropped,
    },
    weeks,
    prs: rows,
    quality: qualityRates(rows, weeks),
  };
}
