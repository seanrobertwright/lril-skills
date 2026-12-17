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

import { addDays, monthRanges, splitRange } from './dates.mjs';
import { exclusionReason } from './filters.mjs';

export const SEARCH_CAP = 1000;
const PAGE_SIZE = 100;
/** Closing issues and commits read per PR; a PR with more keeps only the first this many. */
const LIST_SIZE = 100;
const TRAILER_RE = /^([A-Za-z0-9][A-Za-z0-9-]*):[ \t]*(\S.*)$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

const QUERY = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: ${PAGE_SIZE}, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number title url createdAt mergedAt headRefName
        headRepository { nameWithOwner }
        closingIssuesReferences(first: ${LIST_SIZE}) { nodes { number repository { nameWithOwner } } }
        commits(first: ${LIST_SIZE}) { nodes { commit { message } } }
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

/** The `Key: value` trailer lines in the last paragraph of a commit message, in order. */
export function parseTrailers(message) {
  const paragraphs = String(message ?? '')
    .replaceAll('\r\n', '\n')
    .trim()
    .split(/\n[ \t]*\n/);
  if (paragraphs.length < 2) return [];
  return paragraphs
    .at(-1)
    .split('\n')
    .map((line) => TRAILER_RE.exec(line.trim()))
    .filter(Boolean)
    .map(([, key, value]) => ({ key, value: value.trim() }));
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
    headRef: typeof node.headRefName === 'string' ? node.headRefName : null,
    baseIsFork: node.repository.isFork === true,
    baseParent: node.repository.parent?.nameWithOwner ?? null,
    closingIssues: (node.closingIssuesReferences?.nodes ?? [])
      .filter((issue) => issue?.repository?.nameWithOwner && Number.isInteger(issue.number))
      .map((issue) => ({ repo: issue.repository.nameWithOwner, number: issue.number })),
    commits: (node.commits?.nodes ?? []).map((c) => ({ trailers: parseTrailers(c?.commit?.message) })),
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
 * Fetch merged PRs from `config.baseline` through `todayDate`, dropping excluded repos and fork
 * syncs. Returns `{ prs, dropped, queries }`.
 *
 * GitHub's `merged:` dates are UTC, while the baseline and today are dates in the configured
 * zone, so the search runs one day wider on each side. The analyzer trims to the zone's dates.
 */
export function fetchMergedPrs({ config, todayDate, run = ghRunner, login = currentLogin(run) }) {
  const queries = [];
  const seen = new Map();
  for (const range of monthRanges(addDays(config.baseline, -1), addDays(todayDate, 1))) {
    for (const pr of searchRange(run, login, range, queries)) seen.set(pr.id, pr);
  }
  const prs = [];
  const dropped = { 'excluded repo': 0, 'fork sync': 0 };
  for (const pr of seen.values()) {
    const reason = exclusionReason(pr, config);
    if (reason) dropped[reason] += 1;
    else prs.push(pr);
  }
  return { prs, dropped, queries };
}
