/**
 * The GitHub reader: finds merged PRs authored by the signed-in `gh` user, in any repo.
 *
 * It issues one search per calendar month from the baseline to today. GitHub search returns at
 * most 1,000 results per query, so a month that reports more than that is split in half, and
 * halved again, until each query fits.
 *
 * `run(args)` runs `gh` with an argument list and returns stdout; tests inject a fake.
 */

import { execFileSync } from 'node:child_process';

import { addDays, dateInZone, monthRanges, splitRange } from './dates.mjs';
import { exclusionReason } from './filters.mjs';
import { PRS_FILE } from './store.mjs';

export const SEARCH_CAP = 1000;
const PAGE_SIZE = 100;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

const QUERY = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: ${PAGE_SIZE}, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number title url createdAt mergedAt
        headRepository { nameWithOwner }
        repository { nameWithOwner isFork parent { nameWithOwner } }
      }
    }
  }
}`;

export function ghRunner(args) {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const detail = String(err.stderr ?? '').trim() || err.message;
    throw new Error(`gh ${args[0]} ${args[1]} failed: ${detail.split('\n')[0]}`);
  }
}

export function currentLogin(run = ghRunner) {
  const login = run(['api', 'user', '--jq', '.login']).trim();
  if (!LOGIN_RE.test(login)) throw new Error(`gh returned an unexpected login: "${login}"`);
  return login;
}

function toRecord(node) {
  const repo = node.repository.nameWithOwner;
  return {
    id: `${repo}#${node.number}`,
    repo,
    number: node.number,
    title: node.title,
    url: node.url,
    createdAt: node.createdAt,
    mergedAt: node.mergedAt,
    headRepo: node.headRepository?.nameWithOwner ?? null,
    baseIsFork: node.repository.isFork === true,
    baseParent: node.repository.parent?.nameWithOwner ?? null,
  };
}

function searchPage(run, q, after) {
  const args = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `q=${q}`];
  if (after) args.push('-f', `after=${after}`);
  const body = JSON.parse(run(args));
  if (body.errors?.length) throw new Error(`GitHub search failed: ${body.errors.map((e) => e.message).join('; ')}`);
  return body.data.search;
}

/** All merged PRs by `login` in one date range, splitting the range while it exceeds the cap. */
function searchRange(run, login, range, queries) {
  const q = `author:${login} is:pr is:merged merged:${range.from}..${range.to}`;
  const first = searchPage(run, q, null);
  queries.push({ range, count: first.issueCount });
  if (first.issueCount > SEARCH_CAP) {
    const halves = splitRange(range);
    if (halves) return halves.flatMap((half) => searchRange(run, login, half, queries));
    throw new Error(`more than ${SEARCH_CAP} merged PRs on ${range.from}; GitHub search cannot list them all`);
  }
  const nodes = [...first.nodes];
  let page = first;
  while (page.pageInfo.hasNextPage) {
    page = searchPage(run, q, page.pageInfo.endCursor);
    nodes.push(...page.nodes);
  }
  // Non-PR nodes come back as empty objects from the inline fragment.
  return nodes.filter((n) => n && n.number !== undefined).map(toRecord);
}

/**
 * Fetch merged PRs from `from` (default: the day before `config.baseline`) through the day after
 * `todayDate`, dropping excluded repos and fork syncs. Returns `{ prs, dropped, queries }`.
 * `onMonth({ range, prs })` is called with each calendar month's kept PRs as soon as that month
 * has been searched.
 *
 * GitHub's `merged:` dates are UTC, while the baseline and today are dates in the configured
 * zone, so the search runs one day wider on each side. The analyzer trims to the zone's dates.
 */
export function fetchMergedPrs({
  config,
  todayDate,
  run = ghRunner,
  login = currentLogin(run),
  from = addDays(config.baseline, -1),
  onMonth = () => {},
}) {
  const queries = [];
  const prs = [];
  const dropped = { 'excluded repo': 0, 'fork sync': 0 };
  const to = addDays(todayDate, 1);
  const seen = new Set();
  for (const range of monthRanges(from < to ? from : to, to)) {
    const month = new Map();
    for (const pr of searchRange(run, login, range, queries)) {
      if (!seen.has(pr.id)) month.set(pr.id, pr);
    }
    const kept = [];
    for (const pr of month.values()) {
      seen.add(pr.id);
      const reason = exclusionReason(pr, config);
      if (reason) dropped[reason] += 1;
      else kept.push(pr);
    }
    prs.push(...kept);
    onMonth({ range, prs: kept });
  }
  return { prs, dropped, queries };
}

const DETAIL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefName additions deletions changedFiles
      commits { totalCount }
    }
  }
}`;

/** One PR-detail call: the head branch and the PR's size. */
function prDetails(run, pr) {
  const [owner, name] = pr.repo.split('/');
  const args = ['api', 'graphql', '-f', `query=${DETAIL_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${pr.number}`];
  const body = JSON.parse(run(args));
  if (body.errors?.length) throw new Error(`GitHub PR lookup for ${pr.id} failed: ${body.errors.map((e) => e.message).join('; ')}`);
  const detail = body.data?.repository?.pullRequest;
  if (!detail) throw new Error(`GitHub returned no PR for ${pr.id}`);
  return {
    headRef: detail.headRefName,
    additions: detail.additions,
    deletions: detail.deletions,
    changedFiles: detail.changedFiles,
    commitCount: detail.commits.totalCount,
  };
}

/**
 * The GitHub reader for the collector. Its cursor is `{ baseline, searchedThrough }`: every UTC
 * merge date before `searchedThrough` has been searched and stored. A run searches again from
 * that date (inclusive, since a merge can land on it after the run) and asks for details only of
 * PRs not already stored, so a run with no new merges makes no PR-detail calls. A changed
 * baseline discards the cursor and searches from the new baseline; stored PRs are still skipped.
 *
 * The cursor advances after each month, so an interrupted backfill resumes where it stopped.
 */
export function githubReader({ config, todayDate, nowMs, run = ghRunner, login }) {
  const utcToday = dateInZone(nowMs, 'UTC');
  return {
    source: 'github',
    file: PRS_FILE,
    read({ cursor, has, save }) {
      const resume = cursor?.baseline === config.baseline && typeof cursor.searchedThrough === 'string';
      fetchMergedPrs({
        config,
        todayDate,
        run,
        login: login ?? currentLogin(run),
        ...(resume ? { from: cursor.searchedThrough } : {}),
        onMonth({ range, prs }) {
          const fresh = prs.filter((pr) => !has(pr.id)).map((pr) => ({ ...pr, ...prDetails(run, pr) }));
          const searchedThrough = range.to < utcToday ? range.to : utcToday;
          save(fresh, { baseline: config.baseline, searchedThrough });
        },
      });
    },
  };
}
