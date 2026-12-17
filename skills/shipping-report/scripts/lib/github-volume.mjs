/**
 * The GitHub reader for volume: one GraphQL call per stored PR (plus one per further FILES
 * files) for its commit count, lines added and deleted, files changed, and every changed file with
 * its own line counts, so the analyzer can leave lockfiles and generated files out (see
 * volume.mjs). A merged PR's volume does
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
import { ghRunner, graphql, GraphqlError } from './github.mjs';
import { PRS_FILE, readPrs } from './store.mjs';
import { count } from './volume.mjs';

const FILES = 100;
const BATCH = 20;

const QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      additions deletions changedFiles
      commits { totalCount }
      files(first: ${FILES}, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { path additions deletions }
      }
    }
  }
}`;

/** A PR GitHub answered with an error for; other PRs can still be read. */
class VolumeUnavailable extends Error {}

/** One page of a PR's volume. Throws VolumeUnavailable when GitHub answers with an error. */
function volumePage(run, owner, name, number, after) {
  let data;
  try {
    data = graphql(run, QUERY, { owner, name, number, after });
  } catch (err) {
    if (err instanceof GraphqlError) throw new VolumeUnavailable(err.message);
    throw err;
  }
  const pull = data?.repository?.pullRequest;
  if (!pull) throw new VolumeUnavailable('GitHub returned no pull request');
  return pull;
}

/**
 * Fetch one PR's volume, paging through its files FILES at a time so every changed file is
 * listed. Throws VolumeUnavailable when GitHub answers with an error.
 */
export function fetchVolume(pr, run = ghRunner) {
  const [owner, name] = pr.repo.split('/');
  const first = volumePage(run, owner, name, pr.number, null);
  const nodes = [...(first.files?.nodes ?? [])];
  let page = first;
  while (page.files?.pageInfo?.hasNextPage && page.files.pageInfo.endCursor) {
    page = volumePage(run, owner, name, pr.number, page.files.pageInfo.endCursor);
    nodes.push(...(page.files?.nodes ?? []));
  }
  return {
    commits: count(first.commits?.totalCount),
    additions: count(first.additions),
    deletions: count(first.deletions),
    changedFiles: count(first.changedFiles),
    files: nodes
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
