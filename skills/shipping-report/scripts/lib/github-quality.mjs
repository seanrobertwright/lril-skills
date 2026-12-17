/**
 * The GitHub reader for quality detail: one GraphQL call per merged PR for what the quality
 * signals need (see quality.mjs). The detail of a merged PR does not change, so a PR whose stored
 * record already carries it is not fetched again.
 *
 * Each list is read up to its GraphQL page size (FILES and REVIEWS per PR, COMMITS per PR, SUITES
 * per commit, RUNS per suite); anything past that is not seen. Check runs are filtered on GitHub's
 * side to completed runs with a failing conclusion.
 *
 * `run(args)` runs `gh` with an argument list and returns stdout; tests inject a fake.
 */

import { ghRunner } from './github.mjs';

const FILES = 100;
const REVIEWS = 100;
const COMMITS = 100;
const SUITES = 20;
const RUNS = 50;
export const FAILING_CONCLUSIONS = ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE'];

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
