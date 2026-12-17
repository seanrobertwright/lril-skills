/**
 * Which PRs and Archon runs count. The GitHub reader drops PRs before storing, and the analyzer
 * applies the same rule again, so a repo added to the exclude list after a run is still left out.
 */

import { dateInZone, parseTimestamp } from './dates.mjs';

/** True when two `owner/name` repo names are the same repo; GitHub compares them case-insensitively. */
export function sameRepo(a, b) {
  return String(a).toLowerCase() === String(b).toLowerCase();
}

/**
 * A fork sync merges a fork into itself: the PR's base repo is a fork, and its head is either
 * that same fork or the fork's upstream parent.
 */
export function isForkSync(pr) {
  if (!pr.baseIsFork || !pr.headRepo) return false;
  return sameRepo(pr.headRepo, pr.repo) || (pr.baseParent != null && sameRepo(pr.headRepo, pr.baseParent));
}

/** True when `repo` (`owner/name`) is on the config's exclude list. */
export function isExcludedRepo(repo, config) {
  return config.exclude.includes(String(repo).toLowerCase());
}

/** The reason a PR is left out of every metric, or null when it counts. */
export function exclusionReason(pr, config) {
  if (isExcludedRepo(pr.repo, config)) return 'excluded repo';
  if (isForkSync(pr)) return 'fork sync';
  return null;
}

/**
 * True when an instant's date in the report's time zone falls from the baseline to today,
 * inclusive. A null instant (an unreadable timestamp) is never in range.
 */
export function inReportRange(ms, { baseline, timeZone }, todayDate) {
  if (ms === null) return false;
  const date = dateInZone(ms, timeZone);
  return date >= baseline && date <= todayDate;
}

/**
 * True when an Archon run counts toward the report: it started from the baseline to today and
 * its repo is not excluded. A run with no repo is not excluded; a run with no readable start time
 * cannot be placed and does not count.
 */
export function runCounts(run, config, todayDate) {
  if (run.repo != null && config.exclude.includes(String(run.repo).toLowerCase())) return false;
  return inReportRange(parseTimestamp(run.startedAt), config, todayDate);
}
