import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { currentLogin, fetchMergedPrs, graphql, GraphqlError, SEARCH_CAP, withBackoff } from './lib/github.mjs';

const config = { baseline: '2026-01-01', exclude: ['acme/sandbox'], timeZone: 'UTC' };

function node(repo, number, extra = {}) {
  return {
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    createdAt: '2026-01-02T00:00:00Z',
    mergedAt: '2026-01-03T00:00:00Z',
    headRepository: { nameWithOwner: repo },
    repository: { nameWithOwner: repo, isFork: false, parent: null },
    ...extra,
  };
}

/** A fake `gh` that answers searches from `answer(q, after)` and records every query. */
function fakeGh(answer) {
  const queries = [];
  const run = (args) => {
    const field = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
    const q = field('q');
    const after = field('after') ?? null;
    queries.push({ q, after });
    return JSON.stringify({ data: { search: answer(q, after) } });
  };
  return { run, queries };
}

const page = (nodes, issueCount = nodes.length, next = null) => ({
  issueCount,
  pageInfo: { hasNextPage: next !== null, endCursor: next },
  nodes,
});

describe('fetchMergedPrs', () => {
  it('issues one search per calendar month, padded a day each side for time zones', () => {
    // GitHub's merged: dates are UTC; baseline and today are dates in the configured zone, so a
    // merge on either edge can fall on the neighbouring UTC date. The analyzer trims the extra.
    const { run, queries } = fakeGh(() => page([]));
    fetchMergedPrs({ config, todayDate: '2026-03-10', run, login: 'me' });
    assert.deepEqual(
      queries.map((q) => q.q),
      [
        'author:me is:pr is:merged merged:2025-12-31..2025-12-31',
        'author:me is:pr is:merged merged:2026-01-01..2026-01-31',
        'author:me is:pr is:merged merged:2026-02-01..2026-02-28',
        'author:me is:pr is:merged merged:2026-03-01..2026-03-11',
      ],
    );
  });

  it('follows pagination within a month', () => {
    const { run } = fakeGh((q, after) =>
      after === null ? page([node('acme/app', 1)], 2, 'c1') : page([node('acme/app', 2)], 2),
    );
    const { prs } = fetchMergedPrs({ config, todayDate: '2026-01-31', run, login: 'me' });
    assert.deepEqual(prs.map((p) => p.id), ['acme/app#1', 'acme/app#2']);
  });

  it('splits a month that exceeds the search cap', () => {
    const { run, queries } = fakeGh((q) =>
      q.endsWith('2026-01-01..2026-01-31') ? page([], SEARCH_CAP + 1) : page([]),
    );
    fetchMergedPrs({ config, todayDate: '2026-01-31', run, login: 'me' });
    assert.deepEqual(
      queries.map((q) => q.q.split('merged:')[1]),
      ['2025-12-31..2025-12-31', '2026-01-01..2026-01-31', '2026-01-01..2026-01-16', '2026-01-17..2026-01-31', '2026-02-01..2026-02-01'],
    );
  });

  it('drops excluded repos and fork syncs, and normalises records', () => {
    const { run } = fakeGh(() =>
      page([
        node('acme/app', 1),
        node('Acme/Sandbox', 2),
        // A PR inside a fork, head and base in the same fork.
        node('me/upstream-fork', 3, {
          repository: { nameWithOwner: 'me/upstream-fork', isFork: true, parent: { nameWithOwner: 'up/stream' } },
        }),
        // Upstream merged into the fork.
        node('me/upstream-fork', 4, {
          headRepository: { nameWithOwner: 'up/stream' },
          repository: { nameWithOwner: 'me/upstream-fork', isFork: true, parent: { nameWithOwner: 'up/stream' } },
        }),
        // A contribution from my fork to upstream counts.
        node('up/stream', 5, { headRepository: { nameWithOwner: 'me/upstream-fork' } }),
        {}, // an issue node from the search, which the fragment leaves empty
      ]),
    );
    const { prs, dropped } = fetchMergedPrs({ config, todayDate: '2026-01-31', run, login: 'me' });
    assert.deepEqual(prs.map((p) => p.id), ['acme/app#1', 'up/stream#5']);
    assert.deepEqual(dropped, { 'excluded repo': 1, 'fork sync': 2 });
    assert.deepEqual(prs[0], {
      id: 'acme/app#1',
      repo: 'acme/app',
      number: 1,
      title: 'PR 1',
      url: 'https://github.com/acme/app/pull/1',
      createdAt: '2026-01-02T00:00:00Z',
      mergedAt: '2026-01-03T00:00:00Z',
      headRepo: 'acme/app',
      headRef: null,
      baseIsFork: false,
      baseParent: null,
      closingIssues: [],
      commits: [],
    });
  });

  it('records the head branch, the issues a PR closes and its commit trailers', () => {
    const { run } = fakeGh(() =>
      page([
        node('acme/app', 1, {
          headRefName: 'feat/issue-7',
          closingIssuesReferences: {
            nodes: [
              { number: 7, repository: { nameWithOwner: 'acme/app' } },
              { number: 3, repository: { nameWithOwner: 'acme/lib' } },
            ],
          },
          commits: {
            nodes: [
              { commit: { message: 'feat: one\n\nBody text: not a trailer here.\n\nClaude-Session: https://claude.ai/code/session_1\nCo-Authored-By: Bot <b@x.test>' } },
              { commit: { message: 'fix: two\r\n\r\nCloses #7\r\n\r\nShipped-Via: archon' } },
              { commit: { message: 'chore: no trailers' } },
            ],
          },
        }),
      ]),
    );
    const { prs } = fetchMergedPrs({ config, todayDate: '2026-01-31', run, login: 'me' });
    assert.equal(prs[0].headRef, 'feat/issue-7');
    assert.deepEqual(prs[0].closingIssues.map(({ repo, number }) => ({ repo, number })), [
      { repo: 'acme/app', number: 7 },
      { repo: 'acme/lib', number: 3 },
    ]);
    assert.deepEqual(prs[0].commits, [
      {
        trailers: [
          { key: 'Claude-Session', value: 'https://claude.ai/code/session_1' },
          { key: 'Co-Authored-By', value: 'Bot <b@x.test>' },
        ],
      },
      { trailers: [{ key: 'Shipped-Via', value: 'archon' }] },
      { trailers: [] },
    ]);
  });

  it('records the issues each PR closes, with when each was opened and last reopened', () => {
    const issueNode = (repo, number, createdAt, reopens) => ({
      number,
      url: `https://github.com/${repo}/issues/${number}`,
      createdAt,
      repository: { nameWithOwner: repo },
      timelineItems: { nodes: reopens.map((at) => ({ createdAt: at })) },
    });
    const { run } = fakeGh(() =>
      page([
        node('acme/app', 1, {
          closingIssuesReferences: {
            nodes: [
              issueNode('acme/app', 10, '2025-12-20T00:00:00Z', []),
              issueNode('acme/specs', 3, '2025-12-21T00:00:00Z', ['2026-01-09T00:00:00Z']),
            ],
          },
        }),
        node('acme/app', 2, { closingIssuesReferences: { nodes: [] } }),
      ]),
    );
    const { prs } = fetchMergedPrs({ config, todayDate: '2026-01-31', run, login: 'me' });
    assert.deepEqual(prs[0].closingIssues, [
      { repo: 'acme/app', number: 10, url: 'https://github.com/acme/app/issues/10', createdAt: '2025-12-20T00:00:00Z', reopenedAt: null },
      { repo: 'acme/specs', number: 3, url: 'https://github.com/acme/specs/issues/3', createdAt: '2025-12-21T00:00:00Z', reopenedAt: '2026-01-09T00:00:00Z' },
    ]);
    assert.deepEqual(prs[1].closingIssues, []);
  });

  it('asks GitHub for closing issues and their latest reopen', () => {
    let query = '';
    const run = (args) => {
      query = args.find((a) => a.startsWith('query=')) ?? query;
      return JSON.stringify({ data: { search: page([]) } });
    };
    fetchMergedPrs({ config, todayDate: '2026-01-31', run, login: 'me' });
    assert.match(query, /closingIssuesReferences\(first: \d+\)/);
    assert.match(query, /timelineItems\(itemTypes: \[REOPENED_EVENT\], last: 1\)/);
  });

  it('surfaces GraphQL errors', () => {
    const run = () => JSON.stringify({ errors: [{ message: 'rate limited' }] });
    assert.throws(() => fetchMergedPrs({ config, todayDate: '2026-01-31', run, login: 'me' }), /rate limited/);
  });
});

describe('currentLogin', () => {
  it('rejects an unexpected login', () => {
    assert.equal(currentLogin(() => 'octocat\n'), 'octocat');
    assert.throws(() => currentLogin(() => 'not a login'), /unexpected login/);
  });
});

describe('graphql', () => {
  /** What ghRunner throws when gh exits non-zero: the --include headers stay in front of the body. */
  function failing(body) {
    return () => {
      const err = new Error('gh api graphql failed: HTTP 200');
      err.stdout = `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\nX-Ratelimit-Remaining: 4000\r\n\r\n${body}`;
      err.stderr = '';
      throw err;
    };
  }

  it('reads GraphQL errors from a failure whose stdout carries response headers, through withBackoff too', () => {
    const body = JSON.stringify({ errors: [{ message: 'Could not resolve to a PullRequest' }] });
    for (const run of [failing(body), withBackoff(failing(body), { sleep: () => {} })]) {
      assert.throws(() => graphql(run, 'query { x }'), (err) => err instanceof GraphqlError && /Could not resolve/.test(err.message));
    }
  });

  it('reads data from output that carries response headers', () => {
    const run = () => `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({ data: { ok: 1 } })}`;
    assert.deepEqual(graphql(run, 'query { x }'), { ok: 1 });
  });
});
