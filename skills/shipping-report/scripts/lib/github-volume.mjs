/**
 * The GitHub reader for volume: one GraphQL call per stored PR for its commit count, lines added
 * and deleted, files changed, and the first FILES files with their own line counts, so the
 * analyzer can leave lockfiles and generated files out (see volume.mjs). A merged PR's volume does
 * not change, so a PR whose stored record carries `volume` is never fetched again; PRs stored
 * before volume was collected get theirs on the next run.
 *
 * Stored record: `volume: { commits, additions, deletions, changedFiles, files: [{ path, additions, deletions }] }`.
 *
 * A PR GitHub answers with an error for (a deleted repo, lost access) is logged and left without
 * volume, to be tried again next run. Any other failure (network, still rate limited) stops the
 * run, after the volumes read so far are saved.
 *
 * `run(args)` runs `gh` with an argument list and returns stdout; tests inject a fake.
 */

import { exclusionReason } from './filters.mjs';
import { ghRunner } from './github.mjs';
import { PRS_FILE, readPrs } from './store.mjs';

const FILES = 100;
const BATCH = 20;

const QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      additions deletions changedFiles
      commits { totalCount }
      files(first: ${FILES}) { nodes { path additions deletions } }
    }
  }
}`;

/** A PR GitHub answered with an error for; other PRs can still be read. */
class VolumeUnavailable extends Error {}

/** The GraphQL error messages in a response body, or null when it holds none. */
function graphqlErrors(text) {
  try {
    const errors = JSON.parse(text)?.errors;
    return Array.isArray(errors) && errors.length ? errors.map((e) => e.message).join('; ') : null;
  } catch {
    return null;
  }
}

const count = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);

/** Fetch one PR's volume. Throws VolumeUnavailable when GitHub answers with an error. */
export function fetchVolume(pr, run = ghRunner) {
  const [owner, name] = pr.repo.split('/');
  let text;
  try {
    text = run(['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${pr.number}`]);
  } catch (err) {
    const errors = graphqlErrors(String(err.stdout ?? ''));
    if (errors) throw new VolumeUnavailable(errors);
    throw err;
  }
  const errors = graphqlErrors(text);
  if (errors) throw new VolumeUnavailable(errors);
  const pull = JSON.parse(text).data?.repository?.pullRequest;
  if (!pull) throw new VolumeUnavailable('GitHub returned no pull request');
  return {
    commits: count(pull.commits?.totalCount),
    additions: count(pull.additions),
    deletions: count(pull.deletions),
    changedFiles: count(pull.changedFiles),
    files: (pull.files?.nodes ?? [])
      .filter((f) => f && typeof f.path === 'string')
      .map((f) => ({ path: f.path, additions: count(f.additions), deletions: count(f.deletions) })),
  };
}

/**
 * The collector reader for volume. Reads the PRs stored in `dir` when it runs (so it sees what the
 * search reader just saved), skips excluded repos and fork syncs, and saves every `batchSize`
 * PRs. It keeps no cursor: a stored `volume` is the record of what has been read.
 */
export function volumeReader({ dir, config, run = ghRunner, log = () => {}, batchSize = BATCH }) {
  return {
    source: 'volume',
    file: PRS_FILE,
    read({ save }) {
      const todo = readPrs(dir).filter((pr) => !pr.volume && !exclusionReason(pr, config));
      let batch = [];
      try {
        for (const pr of todo) {
          try {
            batch.push({ ...pr, volume: fetchVolume(pr, run) });
          } catch (err) {
            if (!(err instanceof VolumeUnavailable)) throw err;
            log(`${pr.id}: no volume (${err.message})`);
          }
          if (batch.length >= batchSize) {
            save(batch);
            batch = [];
          }
        }
      } finally {
        if (batch.length) save(batch);
      }
    },
  };
}
