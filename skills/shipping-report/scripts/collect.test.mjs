import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { collect } from './lib/collect.mjs';
import { parseTimestamp } from './lib/dates.mjs';
import { githubReader } from './lib/github.mjs';
import { readPrs } from './lib/store.mjs';

const config = { baseline: '2026-01-01', exclude: [], timeZone: 'UTC' };

function withStore(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-store-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function node(repo, number, mergedAt) {
  return {
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    createdAt: '2026-01-02T00:00:00Z',
    mergedAt,
    headRepository: { nameWithOwner: repo },
    repository: { nameWithOwner: repo, isFork: false, parent: null },
  };
}

/**
 * A fake `gh` over a list of merged PR nodes. Searches answer with the nodes whose UTC merge date
 * falls in the queried range; detail queries answer for one PR. Every call is recorded.
 */
function fakeGh(nodes) {
  const calls = { searches: [], details: [] };
  const run = (args) => {
    const field = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
    const q = field('q');
    if (q !== undefined) {
      const [from, to] = q.split('merged:')[1].split('..');
      calls.searches.push(`${from}..${to}`);
      const hits = nodes.filter((n) => n.mergedAt.slice(0, 10) >= from && n.mergedAt.slice(0, 10) <= to);
      return JSON.stringify({
        data: { search: { issueCount: hits.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: hits } },
      });
    }
    const id = `${field('owner')}/${field('name')}#${field('number')}`;
    calls.details.push(id);
    return JSON.stringify({
      data: {
        repository: {
          pullRequest: { headRefName: `feat/${field('number')}`, additions: 10, deletions: 2, changedFiles: 3, commits: { totalCount: 4 } },
        },
      },
    });
  };
  return { run, calls };
}

function runAt(dir, gh, iso) {
  const nowMs = parseTimestamp(iso);
  const todayDate = iso.slice(0, 10);
  return collect({
    dir,
    readers: [githubReader({ config, todayDate, nowMs, run: gh.run, login: 'me', sleep: () => {}, log: () => {} })],
  });
}

describe('collect with the GitHub reader', () => {
  it('fetches PR details once; a second run with no new data makes no detail calls', () =>
    withStore((dir) => {
      const gh = fakeGh([node('acme/app', 1, '2026-02-03T10:00:00Z'), node('acme/app', 2, '2026-03-04T10:00:00Z')]);
      runAt(dir, gh, '2026-03-10T12:00:00Z');
      assert.deepEqual(gh.calls.details.sort(), ['acme/app#1', 'acme/app#2']);
      assert.deepEqual(
        readPrs(dir).map((p) => [p.id, p.headRef, p.additions, p.deletions, p.changedFiles, p.commitCount]),
        [
          ['acme/app#1', 'feat/1', 10, 2, 3, 4],
          ['acme/app#2', 'feat/2', 10, 2, 3, 4],
        ],
      );

      gh.calls.details.length = 0;
      gh.calls.searches.length = 0;
      runAt(dir, gh, '2026-03-11T12:00:00Z');
      assert.deepEqual(gh.calls.details, []);
      // Only the dates since the last run are searched again.
      assert.deepEqual(gh.calls.searches, ['2026-03-10..2026-03-12']);
      assert.equal(readPrs(dir).length, 2);
    }));
});
