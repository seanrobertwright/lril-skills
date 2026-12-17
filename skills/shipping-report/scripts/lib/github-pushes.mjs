/**
 * The GitHub reader for direct pushes ("unreviewed shipping"): commits the signed-in user
 * authored on the default branch of a repo they own, that no merged pull request carries.
 *
 * Repos are the viewer's own (`ownerAffiliations: OWNER`), forks left out, since a fork's default
 * branch moves mostly by syncing upstream. Organisation repos are not read. Excluded repos are
 * skipped. Repos come newest push first, and the list stops at the first repo last pushed before
 * the search start, so a run reads only repos that moved.
 *
 * A commit on the default branch whose associated pull requests include a merged one came in
 * through that PR (merge, squash or rebase) and is skipped. The analyzer also drops any push that
 * is a counted PR's merge commit (see pushes.mjs).
 *
 * Stored record: `{ id: 'owner/repo@sha', repo, sha, branch, committedAt, message, url }`, where
 * `message` is the commit's first line.
 *
 * The cursor is `{ baseline, searchedThrough }`, as for the PR search: commit dates (UTC) from
 * `searchedThrough` on are read again next run, and a changed baseline starts over. GitHub's dates
 * are UTC while the baseline is a date in the configured zone, so the first run starts a day
 * early. A failed read is logged and the pushes stored before are kept, so it never fails the run.
 *
 * `run(args)` runs `gh` with an argument list and returns stdout; tests inject a fake.
 */

import { addDays, dateInZone, parseTimestamp } from './dates.mjs';
import { ghRunner } from './github.mjs';
import { PUSHES_FILE } from './store.mjs';

const PAGE = 100;
const ASSOCIATED_PRS = 5;

const REPOS_QUERY = `query($after: String) {
  viewer {
    id
    repositories(first: ${PAGE}, after: $after, ownerAffiliations: OWNER, isFork: false, orderBy: { field: PUSHED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { nameWithOwner pushedAt defaultBranchRef { name } }
    }
  }
}`;

const HISTORY_QUERY = `query($owner: String!, $name: String!, $author: ID!, $since: GitTimestamp!, $until: GitTimestamp!, $after: String) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef {
      name
      target {
        ... on Commit {
          history(first: ${PAGE}, after: $after, author: { id: $author }, since: $since, until: $until) {
            pageInfo { hasNextPage endCursor }
            nodes {
              oid committedDate messageHeadline url
              associatedPullRequests(first: ${ASSOCIATED_PRS}) { nodes { number merged } }
            }
          }
        }
      }
    }
  }
}`;

function graphql(run, query, vars) {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(vars)) if (value !== null && value !== undefined) args.push('-f', `${key}=${value}`);
  const body = JSON.parse(run(args));
  if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join('; '));
  return body.data;
}

/** The viewer's id and their own non-fork repos with a default branch pushed on or after `sinceDate`. */
function ownedRepos(run, sinceDate, config) {
  const repos = [];
  let viewerId = null;
  let after = null;
  for (;;) {
    const { viewer } = graphql(run, REPOS_QUERY, { after });
    viewerId = viewer.id;
    for (const repo of viewer.repositories.nodes) {
      const pushedMs = parseTimestamp(repo.pushedAt);
      if (pushedMs !== null && dateInZone(pushedMs, 'UTC') < sinceDate) return { viewerId, repos };
      if (!repo.defaultBranchRef?.name) continue;
      if (config.exclude.includes(repo.nameWithOwner.toLowerCase())) continue;
      repos.push({ repo: repo.nameWithOwner, branch: repo.defaultBranchRef.name });
    }
    if (!viewer.repositories.pageInfo.hasNextPage) return { viewerId, repos };
    after = viewer.repositories.pageInfo.endCursor;
  }
}

/** The direct pushes on one repo's default branch between two UTC dates. */
function repoPushes(run, { repo, branch }, author, sinceDate, untilDate) {
  const [owner, name] = repo.split('/');
  const pushes = [];
  let after = null;
  for (;;) {
    const data = graphql(run, HISTORY_QUERY, {
      owner,
      name,
      author,
      since: `${sinceDate}T00:00:00Z`,
      until: `${untilDate}T00:00:00Z`,
      after,
    });
    const history = data.repository?.defaultBranchRef?.target?.history;
    if (!history) return pushes;
    for (const c of history.nodes ?? []) {
      if (!c?.oid || (c.associatedPullRequests?.nodes ?? []).some((p) => p?.merged)) continue;
      pushes.push({
        id: `${repo}@${c.oid}`,
        repo,
        sha: c.oid,
        branch,
        committedAt: c.committedDate,
        message: c.messageHeadline ?? '',
        url: c.url,
      });
    }
    if (!history.pageInfo?.hasNextPage) return pushes;
    after = history.pageInfo.endCursor;
  }
}

export function pushesReader({ config, nowMs, run = ghRunner, log = () => {} }) {
  const utcToday = dateInZone(nowMs, 'UTC');
  return {
    source: 'pushes',
    file: PUSHES_FILE,
    read({ cursor, has, save }) {
      const resume = cursor?.baseline === config.baseline && typeof cursor.searchedThrough === 'string';
      const sinceDate = resume ? cursor.searchedThrough : addDays(config.baseline, -1);
      try {
        const { viewerId, repos } = ownedRepos(run, sinceDate, config);
        for (const repo of repos) {
          save(repoPushes(run, repo, viewerId, sinceDate, addDays(utcToday, 1)).filter((p) => !has(p.id)));
        }
        save([], { baseline: config.baseline, searchedThrough: utcToday });
      } catch (err) {
        log(`Direct pushes not read (${err.message}); using those stored before.`);
      }
    },
  };
}
