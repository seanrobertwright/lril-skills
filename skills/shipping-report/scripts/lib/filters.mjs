/**
 * Which PRs count. The GitHub reader drops these before storing, and the analyzer applies the
 * same rule again, so a repo added to the exclude list after a run is still left out.
 */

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
