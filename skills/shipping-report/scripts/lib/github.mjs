/**
 * The GitHub reader: finds merged PRs authored by the signed-in `gh` user, in any repo.
 *
 * It issues one search per calendar month from the baseline to today. GitHub search returns at
 * most 1,000 results per query, so a month that reports more than that is split in half, and
 * halved again, until each query fits.
 *
 * Each PR record carries `closingIssues`: the issues GitHub links as closed by the PR, each with
 * when it was opened and when it was last reopened, so the analyzer can measure lead time and
 * flag a reopened issue. It also carries `headRef` (the head branch) and `commits`, each with the
 * `Key: value` trailers of its message, so the analyzer can infer the channel a PR came from.
 *
 * `run(args)` runs `gh` with an argument list and returns stdout; tests inject a fake. The
 * collector's reader wraps it in `withBackoff`, so a rate-limited call waits and is retried.
 */

import { execFileSync } from 'node:child_process';

import { addDays, dateInZone, monthRanges, splitRange } from './dates.mjs';
import { exclusionReason } from './filters.mjs';
import { PRS_FILE } from './store.mjs';

export const SEARCH_CAP = 1000;
const PAGE_SIZE = 100;
/** Closing issues read per PR. A PR linking more than this records only the first ones. */
export const CLOSING_ISSUES_LIMIT = 25;
/** Commits read per PR. A PR with more than this records only the first ones. */
const COMMITS_LIMIT = 100;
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
        commits(first: ${COMMITS_LIMIT}) { nodes { commit { message } } }
        repository { nameWithOwner isFork parent { nameWithOwner } }
        closingIssuesReferences(first: ${CLOSING_ISSUES_LIMIT}) {
          nodes {
            number url createdAt
            repository { nameWithOwner }
            timelineItems(itemTypes: [REOPENED_EVENT], last: 1) { nodes { ... on ReopenedEvent { createdAt } } }
          }
        }
      }
    }
  }
}`;

/**
 * Run `gh` with an argument list and return its stdout. `--include` is added so the response
 * headers come back too; `withBackoff` reads the rate-limit headers from them. When gh fails,
 * the thrown error keeps gh's stdout (status line, headers, body) and stderr.
 */
export function ghRunner(args) {
  try {
    return execFileSync('gh', [...args, '--include'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const detail = String(err.stderr ?? '').trim() || err.message;
    const failure = new Error(`gh ${args[0]} ${args[1]} failed: ${detail.split('\n')[0]}`);
    failure.stdout = String(err.stdout ?? '');
    failure.stderr = String(err.stderr ?? '');
    throw failure;
  }
}

/**
 * Split `gh api --include` output into `{ status, headers, body }`, header names lower-cased.
 * Output with no status line is taken as a bare body.
 */
function parseResponse(text) {
  if (!text.startsWith('HTTP/')) return { status: null, headers: {}, body: text };
  const split = /\r?\n\r?\n/.exec(text);
  const head = split ? text.slice(0, split.index) : text;
  const body = split ? text.slice(split.index + split[0].length) : '';
  const [statusLine, ...lines] = head.split(/\r?\n/);
  const headers = {};
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  const status = Number.parseInt(statusLine.split(' ')[1], 10);
  return { status: Number.isInteger(status) ? status : null, headers, body };
}

function graphqlRateLimited(body) {
  try {
    return JSON.parse(body).errors?.some((e) => e.type === 'RATE_LIMITED') === true;
  } catch {
    return false;
  }
}

const MAX_RATE_LIMIT_RETRIES = 10;
const SECONDARY_WAIT_MS = 60_000;

/**
 * How long to wait before retrying a rate-limited response, or null when it was not rate
 * limited. `retry-after` wins; otherwise an exhausted primary limit waits until
 * `x-ratelimit-reset` plus a second; a limit with neither header waits a minute per attempt.
 */
function rateLimitWait({ status, headers, body }, stderr, nowMs, attempt) {
  const limited =
    status === 429 ||
    (status === 403 && (headers['retry-after'] !== undefined || headers['x-ratelimit-remaining'] === '0' || /rate limit/i.test(body))) ||
    (status === 200 && graphqlRateLimited(body)) ||
    (status === null && /rate limit/i.test(stderr));
  if (!limited) return null;
  const retryAfter = Number.parseInt(headers['retry-after'] ?? '', 10);
  if (Number.isInteger(retryAfter) && retryAfter >= 0) return Math.max(retryAfter * 1000, 1000);
  const reset = Number.parseInt(headers['x-ratelimit-reset'] ?? '', 10);
  if (headers['x-ratelimit-remaining'] === '0' && Number.isInteger(reset)) return Math.max(reset * 1000 - nowMs + 1000, 1000);
  return SECONDARY_WAIT_MS * attempt;
}

/** Block the thread for `ms` milliseconds; the whole collector is synchronous. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Wrap a gh runner so a rate-limited call waits as the limit headers say and is retried, up to
 * `MAX_RATE_LIMIT_RETRIES` times. Returns a runner that gives back the response body only.
 */
export function withBackoff(run, { sleep = sleepSync, clock = Date.now, log = () => {} } = {}) {
  return (args) => {
    for (let attempt = 1; ; attempt += 1) {
      let response;
      let stderr = '';
      let failure = null;
      try {
        response = parseResponse(run(args));
      } catch (err) {
        failure = err;
        stderr = String(err.stderr ?? '');
        response = parseResponse(String(err.stdout ?? ''));
      }
      const wait = rateLimitWait(response, stderr, clock(), attempt);
      if (wait === null) {
        if (failure) throw failure;
        return response.body;
      }
      if (attempt > MAX_RATE_LIMIT_RETRIES) {
        throw new Error(`GitHub is still rate limiting after ${MAX_RATE_LIMIT_RETRIES} retries; run again later to resume`);
      }
      log(`GitHub rate limit hit; waiting ${Math.ceil(wait / 1000)} s before retrying.`);
      sleep(wait);
    }
  };
}

/** GitHub answered a GraphQL call with errors; the message joins theirs. */
export class GraphqlError extends Error {}

/** The GraphQL error messages in a response body, or null when it holds none or is not JSON. */
function graphqlErrorMessages(text) {
  try {
    const errors = JSON.parse(text)?.errors;
    return Array.isArray(errors) && errors.length ? errors.map((e) => e.message).join('; ') : null;
  } catch {
    return null;
  }
}

/**
 * Run one GraphQL query through `run` and return its `data`. Each var that is not null or
 * undefined is passed to gh, a number with `-F` (typed) and anything else with `-f` (a string).
 * Throws GraphqlError when the response carries errors, including when gh exits non-zero and
 * keeps the error body on the thrown error's stdout; any other failure is rethrown as it is.
 */
export function graphql(run, query, vars = {}) {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(vars)) {
    if (value !== null && value !== undefined) args.push(typeof value === 'number' ? '-F' : '-f', `${key}=${value}`);
  }
  // ghRunner adds --include, so raw output (and a failure's stdout, which withBackoff rethrows
  // as it is) starts with the response headers; parseResponse keeps only the body.
  let text;
  try {
    text = parseResponse(run(args)).body;
  } catch (err) {
    const errors = graphqlErrorMessages(parseResponse(String(err.stdout ?? '')).body);
    if (errors) throw new GraphqlError(errors);
    throw err;
  }
  const errors = graphqlErrorMessages(text);
  if (errors) throw new GraphqlError(errors);
  return JSON.parse(text).data;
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
      .map(toIssue),
    commits: (node.commits?.nodes ?? []).map((c) => ({ trailers: parseTrailers(c?.commit?.message) })),
  };
}

/** A closing issue: where it lives, when it was opened, and when it was last reopened (or null). */
function toIssue(issue) {
  return {
    repo: issue.repository.nameWithOwner,
    number: issue.number,
    url: issue.url,
    createdAt: issue.createdAt,
    reopenedAt: issue.timelineItems?.nodes?.at(-1)?.createdAt ?? null,
  };
}

function searchPage(run, q, after) {
  try {
    return graphql(run, QUERY, { q, after }).search;
  } catch (err) {
    if (err instanceof GraphqlError) throw new Error(`GitHub search failed: ${err.message}`);
    throw err;
  }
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

/**
 * The GitHub reader for the collector. Its cursor is `{ baseline, searchedThrough }`: every UTC
 * merge date before `searchedThrough` has been searched and stored. A run searches again from
 * that date (inclusive, since a merge can land on it after the run) and saves only PRs not
 * already stored, so a run with no new merges re-searches the latest dates and stores nothing.
 * A changed baseline discards the cursor and searches from the new baseline; stored PRs are
 * still skipped.
 *
 * The cursor advances after each month, so an interrupted backfill resumes where it stopped.
 * `backoff` (`{ sleep, clock, log }`) is passed to `withBackoff`. `enrich(prs, gh)` adds detail
 * to a month's new PRs before they are saved, through the same rate-limited runner; it is called
 * only for PRs not already stored, so a run with no new merges makes no detail calls.
 */
export function githubReader({ config, todayDate, nowMs, run = ghRunner, login, backoff, enrich = (prs) => prs }) {
  const utcToday = dateInZone(nowMs, 'UTC');
  const gh = withBackoff(run, backoff);
  return {
    source: 'github',
    file: PRS_FILE,
    read({ cursor, has, save }) {
      const resume = cursor?.baseline === config.baseline && typeof cursor.searchedThrough === 'string';
      fetchMergedPrs({
        config,
        todayDate,
        run: gh,
        login: login ?? currentLogin(gh),
        ...(resume ? { from: cursor.searchedThrough } : {}),
        onMonth({ range, prs }) {
          const fresh = prs.filter((pr) => !has(pr.id));
          const searchedThrough = range.to < utcToday ? range.to : utcToday;
          save(fresh.length ? enrich(fresh, gh) : fresh, { baseline: config.baseline, searchedThrough });
        },
      });
    },
  };
}
