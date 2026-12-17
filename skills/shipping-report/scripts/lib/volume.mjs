/**
 * Volume: the supporting detail per PR (commits, lines added and deleted, files changed). Called
 * by the analyzer; reads no files and no clock.
 *
 * A stored PR may carry `volume` as the GitHub volume reader stores it (see github-volume.mjs):
 *   { commits, additions, deletions, changedFiles, files: [{ path, additions, deletions }] }
 * where the totals cover the whole PR and `files` lists at most the first page of its files.
 *
 * Line and file counts leave out every listed file matching the `lineCountExclude` globs: the
 * matching files' lines are taken off the PR's totals, and they are not counted as changed files.
 * A file past the listed page cannot be matched, so its lines stay in.
 */

import { DEFAULT_LINE_COUNT_EXCLUDE, pathMatcher } from './globs.mjs';

const count = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);

/** The globs in effect: the config's list, or the defaults for a config that predates the key. */
export function lineCountGlobs(config) {
  return config.lineCountExclude ?? [...DEFAULT_LINE_COUNT_EXCLUDE];
}

/**
 * `volumeOf(pr)` for the given globs: `{ commits, additions, deletions, files, excludedFiles }`,
 * or null when the PR has no volume detail.
 */
export function volumeCounter(globs) {
  const excluded = pathMatcher(globs);
  return (pr) => {
    const v = pr.volume;
    if (!v || typeof v !== 'object') return null;
    const listed = Array.isArray(v.files) ? v.files.filter((f) => f && typeof f.path === 'string') : [];
    const out = listed.filter((f) => excluded(f.path));
    const sum = (key) => out.reduce((total, f) => total + count(f[key]), 0);
    return {
      commits: count(v.commits),
      additions: Math.max(0, count(v.additions) - sum('additions')),
      deletions: Math.max(0, count(v.deletions) - sum('deletions')),
      files: Math.max(0, Math.max(count(v.changedFiles), listed.length) - out.length),
      excludedFiles: out.length,
    };
  };
}
