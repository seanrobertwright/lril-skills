/**
 * Unreviewed shipping: commits pushed straight to the default branch of a repo the user owns,
 * with no pull request. Called by the analyzer; reads no files and no clock. Direct pushes are a
 * bucket of their own and feed no PR metric (totals, weeks, channels, quality).
 *
 * A stored push is `{ id: 'owner/repo@sha', repo, sha, committedAt, message, url }` (see
 * github-pushes.mjs). The analyzer leaves out, counting each in `dropped`:
 * - `excluded repo`: a repo on the exclude list;
 * - `pull request merge`: the merge commit of a counted PR, which is that PR, not a push;
 * - `bad timestamp`: an unreadable commit time;
 * - `outside range`: a commit date, in the configured zone, outside the report's range.
 *
 * Model: { total, weeks: [{ week, start, pushes }], repos: [{ repo, pushes }],
 *          recent: [{ id, repo, sha, url, title, committedAt, date }], dropped }
 * `weeks` matches the report's weeks, oldest first; `repos` is busiest first; `recent` is newest
 * first and holds every counted push.
 */

import { dateInZone, isoWeek, parseTimestamp } from './dates.mjs';
import { isExcludedRepo } from './filters.mjs';

/** The first line of a commit message. */
function headline(message) {
  return String(message ?? '').replaceAll('\r\n', '\n').split('\n')[0].trim();
}

/**
 * The direct-push bucket. `mergeCommits` holds the lower-cased merge commit shas of the counted
 * PRs; `weeks` is the report's week list (`{ week, start }`), and `range` its `{ from, to }`.
 */
export function directPushes({ pushes, config, mergeCommits, range, weeks }) {
  const dropped = { 'excluded repo': 0, 'pull request merge': 0, 'bad timestamp': 0, 'outside range': 0 };
  const counted = [];
  const seen = new Set();
  for (const push of pushes) {
    if (seen.has(push.id)) continue;
    seen.add(push.id);
    if (isExcludedRepo(push.repo, config)) {
      dropped['excluded repo'] += 1;
      continue;
    }
    if (mergeCommits.has(String(push.sha).toLowerCase())) {
      dropped['pull request merge'] += 1;
      continue;
    }
    const ms = parseTimestamp(push.committedAt);
    if (ms === null) {
      dropped['bad timestamp'] += 1;
      continue;
    }
    const date = dateInZone(ms, config.timeZone);
    if (date < range.from || date > range.to) {
      dropped['outside range'] += 1;
      continue;
    }
    counted.push({
      ms,
      week: isoWeek(ms, config.timeZone),
      row: { id: push.id, repo: push.repo, sha: push.sha, url: push.url, title: headline(push.message), committedAt: push.committedAt, date },
    });
  }
  counted.sort((a, b) => b.ms - a.ms || a.row.id.localeCompare(b.row.id));

  const perWeek = new Map();
  const perRepo = new Map();
  for (const { week, row } of counted) {
    perWeek.set(week, (perWeek.get(week) ?? 0) + 1);
    const key = row.repo.toLowerCase();
    if (!perRepo.has(key)) perRepo.set(key, { repo: row.repo, pushes: 0 });
    perRepo.get(key).pushes += 1;
  }
  return {
    total: counted.length,
    weeks: weeks.map(({ week, start }) => ({ week, start, pushes: perWeek.get(week) ?? 0 })),
    repos: [...perRepo.values()].sort((a, b) => b.pushes - a.pushes || a.repo.localeCompare(b.repo)),
    recent: counted.map((c) => c.row),
    dropped,
  };
}
