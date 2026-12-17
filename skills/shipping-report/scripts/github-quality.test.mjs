import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { addQuality, fetchRevertCommits } from './lib/github-quality.mjs';

/** A stored PR as the GitHub search reader returns it. */
function storedPr(number, extra = {}) {
  return {
    id: `acme/app#${number}`,
    repo: 'acme/app',
    number,
    title: `PR ${number}`,
    url: `https://github.com/acme/app/pull/${number}`,
    createdAt: '2026-03-02T00:00:00Z',
    mergedAt: '2026-03-02T04:00:00Z',
    headRepo: 'acme/app',
    baseIsFork: false,
    baseParent: null,
    ...extra,
  };
}

/** The shape `gh api graphql` returns for one PR's detail, recorded from a real response. */
const DETAIL = {
  data: {
    repository: {
      pullRequest: {
        author: { login: 'me' },
        body: 'Closes #4',
        mergeCommit: { oid: 'abcdef1234567890abcdef1234567890abcdef12' },
        files: { nodes: [{ path: 'src/a.js' }, { path: 'README.md' }] },
        reviews: {
          nodes: [
            { author: { login: 'copilot-pull-request-reviewer' }, state: 'COMMENTED', submittedAt: '2026-03-02T01:00:00Z' },
            { author: null, state: 'APPROVED', submittedAt: '2026-03-02T02:00:00Z' },
          ],
        },
        commits: {
          nodes: [
            {
              commit: {
                message: 'feat: a\n\nShipped-Via: terminal',
                checkSuites: {
                  nodes: [
                    { checkRuns: { nodes: [{ name: 'test', conclusion: 'FAILURE', completedAt: '2026-03-02T01:30:00Z' }] } },
                    { checkRuns: { nodes: [] } },
                  ],
                },
              },
            },
            { commit: { message: 'fix review', checkSuites: { nodes: [] } } },
          ],
        },
      },
    },
  },
};

function fakeGh(reply = () => JSON.stringify(DETAIL)) {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    return reply(args);
  };
  return { run, calls };
}

describe('addQuality', () => {
  it('fetches and normalises the quality detail of a PR that has none', () => {
    const { run, calls } = fakeGh();
    const [pr] = addQuality({ prs: [storedPr(7)], stored: [], run, log: () => {} });
    assert.deepEqual(pr.quality, {
      author: 'me',
      body: 'Closes #4',
      mergeCommit: 'abcdef1234567890abcdef1234567890abcdef12',
      files: ['src/a.js', 'README.md'],
      commitMessages: ['feat: a\n\nShipped-Via: terminal', 'fix review'],
      reviews: [
        { author: 'copilot-pull-request-reviewer', state: 'COMMENTED', submittedAt: '2026-03-02T01:00:00Z' },
        { author: null, state: 'APPROVED', submittedAt: '2026-03-02T02:00:00Z' },
      ],
      failedChecks: [{ name: 'test', conclusion: 'FAILURE', completedAt: '2026-03-02T01:30:00Z' }],
    });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('owner=acme'));
    assert.ok(calls[0].includes('name=app'));
    assert.ok(calls[0].includes('number=7'));
  });

  it('keeps the stored detail of a PR fetched before, without asking GitHub again', () => {
    const { run, calls } = fakeGh();
    const kept = { author: 'me', body: 'old', mergeCommit: null, files: [], commitMessages: [], reviews: [], failedChecks: [] };
    const [pr] = addQuality({ prs: [storedPr(7)], stored: [storedPr(7, { quality: kept })], run, log: () => {} });
    assert.deepEqual(pr.quality, kept);
    assert.equal(calls.length, 0);
  });

  it('leaves a PR without detail when GitHub refuses, and says so', () => {
    const logs = [];
    const { run } = fakeGh(() => {
      throw new Error('gh api graphql failed: Could not resolve to a Repository');
    });
    const [pr] = addQuality({ prs: [storedPr(7)], stored: [], run, log: (m) => logs.push(m) });
    assert.equal(pr.quality, undefined);
    assert.match(logs.join('\n'), /acme\/app#7: no quality detail \(gh api graphql failed: Could not resolve to a Repository\)/);
  });
});

/** The shape `gh api search/commits` returns, recorded from a real response and trimmed. */
function commitPage(items, total = items.length) {
  return JSON.stringify({ total_count: total, incomplete_results: false, items });
}

function commitItem(sha, repo, date, message) {
  return { sha, repository: { full_name: repo }, commit: { message, committer: { date } } };
}

describe('fetchRevertCommits', () => {
  const config = { baseline: '2026-03-01', exclude: [], timeZone: 'UTC' };

  it('searches the user\'s revert commits over the report range and normalises them', () => {
    const item = commitItem('2f11974', 'acme/app', '2026-03-23T15:24:14.000-04:00', 'Revert "feat"\n\nThis reverts commit c45c68e.');
    const { run, calls } = fakeGh(() => commitPage([item]));
    const { commits } = fetchRevertCommits({ config, todayDate: '2026-03-31', run, login: 'me' });
    assert.deepEqual(commits, [
      { id: 'acme/app@2f11974', repo: 'acme/app', sha: '2f11974', committedAt: '2026-03-23T15:24:14.000-04:00', message: 'Revert "feat"\n\nThis reverts commit c45c68e.' },
    ]);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 3), ['api', '-X', 'GET']);
    assert.ok(calls[0].includes('search/commits'));
    assert.ok(calls[0].includes('q=author:me "This reverts commit" committer-date:2026-02-28..2026-04-01'));
  });

  it('reads every page, and drops commits in excluded repos', () => {
    const page1 = Array.from({ length: 100 }, (_, i) => commitItem(`a${i}`, 'acme/app', '2026-03-02T00:00:00Z', 'This reverts commit 1234567.'));
    const page2 = [commitItem('b0', 'acme/sandbox', '2026-03-02T00:00:00Z', 'This reverts commit 1234567.')];
    const { run, calls } = fakeGh((args) => (args.includes('page=1') ? commitPage(page1, 101) : commitPage(page2, 101)));
    const { commits } = fetchRevertCommits({ config: { ...config, exclude: ['acme/sandbox'] }, todayDate: '2026-03-31', run, login: 'me' });
    assert.equal(calls.length, 2);
    assert.equal(commits.length, 100);
    assert.ok(commits.every((c) => c.repo === 'acme/app'));
  });
});
