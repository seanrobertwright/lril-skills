import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { collect } from './lib/collect.mjs';
import { pushesReader } from './lib/github-pushes.mjs';
import { parseTimestamp } from './lib/dates.mjs';
import { PUSHES_FILE, readCursors, readRecords } from './lib/store.mjs';

const config = { baseline: '2026-03-01', exclude: ['me/sandbox'], timeZone: 'UTC' };
const nowMs = parseTimestamp('2026-03-15T12:00:00Z');

function withStore(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-pushes-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function commit(oid, committedDate, prs = []) {
  return {
    oid,
    committedDate,
    messageHeadline: `chore: ${oid}`,
    url: `https://github.com/me/app/commit/${oid}`,
    associatedPullRequests: { nodes: prs },
  };
}

/** The shapes `gh api graphql` returns for the owned-repo list and a default branch's history. */
function fakeGh(calls, { repos, history, failRepos = false, morePrs = {} }) {
  return (args) => {
    calls.push(args);
    const query = args.find((a) => a.startsWith('query='));
    if (query.includes('object(oid:')) {
      // The later pages of one commit's associated PRs: one page per call, in order.
      const oid = args.find((a) => a.startsWith('oid=')).slice('oid='.length);
      const after = args.find((a) => a.startsWith('after='))?.slice('after='.length);
      const pages = morePrs[oid];
      const i = Number(after.split('-')[1]) + 1; // cursor p-N is followed by page N + 1
      const hasNextPage = i + 1 < pages.length;
      return JSON.stringify({
        data: {
          repository: {
            object: {
              associatedPullRequests: { pageInfo: { hasNextPage, endCursor: hasNextPage ? `p-${i}` : null }, nodes: pages[i] },
            },
          },
        },
      });
    }
    if (query.includes('repositories(')) {
      if (failRepos) throw new Error('gh api graphql failed: HTTP 502');
      return JSON.stringify({
        data: { viewer: { id: 'U_me', repositories: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: repos } } },
      });
    }
    const name = args.find((a) => a.startsWith('name=')).slice('name='.length);
    const since = args.find((a) => a.startsWith('since=')).slice('since='.length);
    const nodes = (history[name] ?? []).filter((c) => c.committedDate >= since);
    return JSON.stringify({
      data: {
        repository: {
          defaultBranchRef: { name: 'main', target: { history: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } },
        },
      },
    });
  };
}

const repos = [
  { nameWithOwner: 'me/app', pushedAt: '2026-03-12T00:00:00Z', defaultBranchRef: { name: 'main' } },
  { nameWithOwner: 'me/sandbox', pushedAt: '2026-03-11T00:00:00Z', defaultBranchRef: { name: 'main' } },
  { nameWithOwner: 'me/empty', pushedAt: '2026-03-10T00:00:00Z', defaultBranchRef: null },
  { nameWithOwner: 'me/old', pushedAt: '2025-06-01T00:00:00Z', defaultBranchRef: { name: 'main' } },
];

/** A commit whose first page of associated PRs is full of unmerged ones, with more pages after. */
function busyCommit(oid, committedDate) {
  const unmerged = [1, 2, 3, 4, 5].map((number) => ({ number, merged: false }));
  return { ...commit(oid, committedDate, unmerged), associatedPullRequests: { pageInfo: { hasNextPage: true, endCursor: 'p-0' }, nodes: unmerged } };
}

describe('pushesReader', () => {
  it('stores commits on default branches of owned repos that no merged PR carries', () =>
    withStore((dir) => {
      const calls = [];
      const history = {
        app: [
          commit('aaa', '2026-03-03T10:00:00Z'),
          commit('bbb', '2026-03-04T10:00:00Z', [{ number: 7, merged: true }]),
          commit('ccc', '2026-03-05T10:00:00Z', [{ number: 8, merged: false }]),
        ],
        sandbox: [commit('ddd', '2026-03-03T10:00:00Z')],
      };
      const result = collect({ dir, readers: [pushesReader({ config, nowMs, run: fakeGh(calls, { repos, history }) })] });
      const stored = readRecords(dir, PUSHES_FILE);
      assert.deepEqual(
        stored.map((p) => p.id),
        ['me/app@aaa', 'me/app@ccc'],
      );
      assert.deepEqual(stored[0], {
        id: 'me/app@aaa',
        repo: 'me/app',
        sha: 'aaa',
        branch: 'main',
        committedAt: '2026-03-03T10:00:00Z',
        message: 'chore: aaa',
        url: 'https://github.com/me/app/commit/aaa',
      });
      assert.equal(result.pushes.saved, 2);
      const historyCalls = calls.filter((a) => a.some((x) => x.startsWith('name=')));
      assert.deepEqual(
        historyCalls.map((a) => a.find((x) => x.startsWith('name='))),
        ['name=app'],
        'excluded, branchless and long-idle repos are not read',
      );
      assert.ok(historyCalls[0].includes('author=U_me'));
      assert.ok(historyCalls[0].includes('since=2026-02-28T00:00:00Z'));
      assert.deepEqual(readCursors(dir).pushes, { baseline: '2026-03-01', searchedThrough: '2026-03-15' });
    }));

  it('reads only from the date the last run reached', () =>
    withStore((dir) => {
      const history = { app: [commit('aaa', '2026-03-03T10:00:00Z'), commit('eee', '2026-03-15T09:00:00Z')] };
      collect({ dir, readers: [pushesReader({ config, nowMs, run: fakeGh([], { repos, history }) })] });
      const calls = [];
      const later = parseTimestamp('2026-03-20T12:00:00Z');
      const pushedAgain = [{ ...repos[0], pushedAt: '2026-03-15T09:00:00Z' }, ...repos.slice(1)];
      collect({ dir, readers: [pushesReader({ config, nowMs: later, run: fakeGh(calls, { repos: pushedAgain, history }) })] });
      const since = calls.find((a) => a.some((x) => x.startsWith('name='))).find((x) => x.startsWith('since='));
      assert.equal(since, 'since=2026-03-15T00:00:00Z');
      assert.deepEqual(readRecords(dir, PUSHES_FILE).map((p) => p.id), ['me/app@aaa', 'me/app@eee']);
    }));

  it('logs a failed read and keeps the pushes stored before, without failing the run', () =>
    withStore((dir) => {
      const logs = [];
      const run = fakeGh([], { repos, history: {}, failRepos: true });
      collect({ dir, readers: [pushesReader({ config, nowMs, run, log: (m) => logs.push(m) })] });
      assert.match(logs.join('\n'), /Direct pushes not read \(gh api graphql failed: HTTP 502\)/);
      assert.equal(readCursors(dir).pushes, undefined);
    }));

  it('pages through a commit\'s associated PRs past the first few before calling it a direct push', () =>
    withStore((dir) => {
      const calls = [];
      const history = { app: [busyCommit('mmm', '2026-03-03T10:00:00Z'), busyCommit('nnn', '2026-03-04T10:00:00Z')] };
      const morePrs = {
        // mmm: a merged PR on the third page, so a merged PR carries it.
        mmm: [null, [{ number: 6, merged: false }], [{ number: 7, merged: true }]],
        // nnn: no merged PR on any page, so it is a direct push.
        nnn: [null, [{ number: 8, merged: false }]],
      };
      collect({ dir, readers: [pushesReader({ config, nowMs, run: fakeGh(calls, { repos, history, morePrs }) })] });
      assert.deepEqual(readRecords(dir, PUSHES_FILE).map((p) => p.sha), ['nnn']);
      assert.equal(calls.filter((a) => a.some((x) => x.startsWith('oid='))).length, 3);
    }));
});
