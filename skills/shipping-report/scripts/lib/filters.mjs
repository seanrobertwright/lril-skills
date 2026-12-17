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

/** The reason a PR is left out of every metric, or null when it counts. */
export function exclusionReason(pr, config) {
  if (config.exclude.includes(pr.repo.toLowerCase())) return 'excluded repo';
  if (isForkSync(pr)) return 'fork sync';
  return null;
}
