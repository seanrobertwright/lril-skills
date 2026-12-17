/**
 * The GitHub reader for quality detail: one GraphQL call per merged PR for what the quality
 * signals need (see quality.mjs). The detail of a merged PR does not change, so a PR whose stored
 * record already carries it is not fetched again.
 *
 * Each list is read up to its GraphQL page size (FILES and REVIEWS per PR, COMMITS per PR, SUITES
 * per commit, RUNS per suite); anything past that is not seen. Check runs are filtered on GitHub's
 * side to completed runs with a failing conclusion.
 *
 * It also finds revert commits pushed straight to a branch (fetchRevertCommits), which no merged
 * PR carries.
 *
 * `run(args)` runs `gh` with an argument list and returns stdout; tests inject a fake.
 */

import { addDays } from './dates.mjs';
import { exclusionReason } from './filters.mjs';
import { ghRunner, SEARCH_CAP } from './github.mjs';
import { REVERT_COMMITS_FILE } from './store.mjs';

const FILES = 100;
const REVIEWS = 100;
const COMMITS = 100;
const SUITES = 20;
const RUNS = 50;
const FAILING_CONCLUSIONS = ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE'];

const QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      author { login }
      body
      mergeCommit { oid }
      files(first: ${FILES}) { nodes { path } }
      reviews(first: ${REVIEWS}) { nodes { author { login } state submittedAt } }
      commits(first: ${COMMITS}) {
        nodes {
          commit {
            message
            checkSuites(first: ${SUITES}) {
              nodes {
                checkRuns(first: ${RUNS}, filterBy: { status: COMPLETED, conclusions: [${FAILING_CONCLUSIONS.join(', ')}] }) {
                  nodes { name conclusion completedAt }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

const nodes = (connection) => (connection?.nodes ?? []).filter(Boolean);

function toQuality(pull) {
  return {
    author: pull.author?.login ?? null,
    body: pull.body ?? '',
    mergeCommit: pull.mergeCommit?.oid ?? null,
    files: nodes(pull.files).map((f) => f.path),
    commitMessages: nodes(pull.commits).map((c) => c.commit?.message ?? ''),
    reviews: nodes(pull.reviews).map((r) => ({ author: r.author?.login ?? null, state: r.state, submittedAt: r.submittedAt ?? null })),
    failedChecks: nodes(pull.commits).flatMap((c) =>
      nodes(c.commit?.checkSuites).flatMap((s) =>
        nodes(s.checkRuns).map((r) => ({ name: r.name, conclusion: r.conclusion, completedAt: r.completedAt ?? null })),
      ),
    ),
  };
}

/** Fetch one PR's quality detail. Throws when GitHub has no such PR or the call fails. */
export function fetchQuality(pr, run = ghRunner) {
  const [owner, name] = pr.repo.split('/');
  const body = JSON.parse(
    run(['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${pr.number}`]),
  );
  if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join('; '));
  const pull = body.data?.repository?.pullRequest;
  if (!pull) throw new Error('GitHub returned no pull request');
  return toQuality(pull);
}

/**
 * `prs` with a `quality` record on each: carried over from the `stored` record of the same id when
 * it has one, otherwise fetched. A PR whose fetch fails is returned without one and logged, so a
 * single missing repo never stops the report.
 */
export function addQuality({ prs, stored, run = ghRunner, log = () => {} }) {
  const known = new Map(stored.filter((p) => p.quality).map((p) => [p.id, p.quality]));
  return prs.map((pr) => {
    if (known.has(pr.id)) return { ...pr, quality: known.get(pr.id) };
    try {
      return { ...pr, quality: fetchQuality(pr, run) };
    } catch (err) {
      log(`${pr.id}: no quality detail (${err.message})`);
      return pr;
    }
  });
}

const COMMIT_PAGE = 100;

/**
 * Revert commits by `login` committed from the baseline through `todayDate`, as
 * `{ id: 'owner/repo@sha', repo, sha, committedAt, message }`, minus excluded repos. GitHub's
 * commit search covers default branches only, which is where a revert pushed without a PR lands.
 * Like the PR search, the range runs one day wider on each side, because GitHub's dates are UTC.
 * GitHub returns at most SEARCH_CAP results; `truncated` is true when more matched.
 */
export function fetchRevertCommits({ config, todayDate, run = ghRunner, login }) {
  const q = `author:${login} "This reverts commit" committer-date:${addDays(config.baseline, -1)}..${addDays(todayDate, 1)}`;
  const items = [];
  let total = 0;
  for (let page = 1; (page - 1) * COMMIT_PAGE < SEARCH_CAP; page += 1) {
    const body = JSON.parse(run(['api', '-X', 'GET', 'search/commits', '-f', `q=${q}`, '-f', `per_page=${COMMIT_PAGE}`, '-f', `page=${page}`]));
    const pageItems = body.items ?? [];
    total = body.total_count ?? 0;
    items.push(...pageItems);
    if (pageItems.length < COMMIT_PAGE || items.length >= total) break;
  }
  const commits = items
    .map((item) => ({
      id: `${item.repository.full_name}@${item.sha}`,
      repo: item.repository.full_name,
      sha: item.sha,
      committedAt: item.commit?.committer?.date ?? null,
      message: item.commit?.message ?? '',
    }))
    .filter((c) => !exclusionReason(c, config));
  return { commits, truncated: total > items.length };
}

/**
 * The collector reader for revert commits: one commit search per run over the whole range (it is
 * a single search, so it keeps no cursor). If the search fails, the reason is logged and the
 * revert commits stored before are kept, so a failed search never fails the run.
 */
export function revertCommitsReader({ config, todayDate, run = ghRunner, login, log = () => {} }) {
  return {
    source: 'reverts',
    file: REVERT_COMMITS_FILE,
    read({ save }) {
      try {
        const found = fetchRevertCommits({ config, todayDate, run, login });
        if (found.truncated) log(`More revert commits matched than GitHub search returns; only the first ${SEARCH_CAP} are seen.`);
        save(found.commits);
      } catch (err) {
        log(`Revert commits not searched (${err.message}); using those stored before.`);
      }
    },
  };
}
