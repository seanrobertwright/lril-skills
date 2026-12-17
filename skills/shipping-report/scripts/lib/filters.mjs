/**
 * Which PRs count. The GitHub reader drops these before storing, and the analyzer applies the
 * same rule again, so a repo added to the exclude list after a run is still left out.
 */

/**
 * A fork sync merges a fork into itself: the PR's base repo is a fork, and its head is either
 * that same fork or the fork's upstream parent.
 */
export function isForkSync(pr) {
  if (!pr.baseIsFork || !pr.headRepo) return false;
  const head = pr.headRepo.toLowerCase();
  return head === pr.repo.toLowerCase() || (pr.baseParent != null && head === pr.baseParent.toLowerCase());
}

/** The reason a PR is left out of every metric, or null when it counts. */
export function exclusionReason(pr, config) {
  if (config.exclude.includes(pr.repo.toLowerCase())) return 'excluded repo';
  if (isForkSync(pr)) return 'fork sync';
  return null;
}
