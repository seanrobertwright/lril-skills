import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { addQuality } from './lib/github-quality.mjs';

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
