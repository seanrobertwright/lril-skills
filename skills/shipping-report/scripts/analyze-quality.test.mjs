import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { analyze } from './lib/analyze.mjs';

const config = { baseline: '2026-03-02', exclude: [], timeZone: 'UTC' };

let next = 100;
/** A stored PR merged at noon UTC on `mergedDate`, opened an hour earlier. */
function pr(mergedDate, extra = {}) {
  const number = extra.number ?? next++;
  const repo = extra.repo ?? 'acme/app';
  return {
    id: `${repo}#${number}`,
    repo,
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    createdAt: `${mergedDate}T11:00:00Z`,
    mergedAt: `${mergedDate}T12:00:00Z`,
    headRepo: repo,
    baseIsFork: false,
    baseParent: null,
    ...extra,
  };
}

function quality(extra = {}) {
  return { author: 'me', body: '', mergeCommit: null, files: [], commitMessages: [], reviews: [], failedChecks: [], ...extra };
}

function byNumber(model, number) {
  return model.prs.find((p) => p.number === number);
}

describe('analyze: reverts', () => {
  it('flags a PR that a later revert PR names by number', () => {
    const original = pr('2026-03-03', { number: 1, title: 'Add search' });
    const revert = pr('2026-03-05', {
      number: 2,
      title: 'Revert "Add search"',
      quality: quality({ body: 'Reverts acme/app#1' }),
    });
    const model = analyze({ config, todayDate: '2026-03-20', prs: [original, revert] });
    assert.deepEqual(byNumber(model, 1).revertedBy, ['acme/app#2']);
    assert.deepEqual(byNumber(model, 2).revertedBy, []);
  });

  it('flags a PR whose merge commit a later revert commit names', () => {
    const original = pr('2026-03-03', { number: 1, quality: quality({ mergeCommit: 'ABCDEF1234567890abcdef1234567890abcdef12' }) });
    const revert = pr('2026-03-10', {
      number: 2,
      title: 'Back out the search change',
      quality: quality({ commitMessages: ['Revert "Add search"\n\nThis reverts commit abcdef1234567.'] }),
    });
    const model = analyze({ config, todayDate: '2026-03-20', prs: [revert, original] });
    assert.deepEqual(byNumber(model, 1).revertedBy, ['acme/app#2']);
  });

  it('does not flag a PR named by a PR that is not a revert, by an earlier revert, or from another repo', () => {
    const original = pr('2026-03-05', { number: 1 });
    const mention = pr('2026-03-06', { number: 2, title: 'Follow on from #1' });
    const earlier = pr('2026-03-04', { number: 3, title: 'Revert "something"', quality: quality({ body: 'Reverts #1' }) });
    const elsewhere = pr('2026-03-07', { number: 4, repo: 'acme/other', title: 'Revert "x"', quality: quality({ body: 'Reverts #1' }) });
    const longer = pr('2026-03-08', { number: 5, title: 'Revert "y"', quality: quality({ body: 'Reverts #10' }) });
    const model = analyze({ config, todayDate: '2026-03-20', prs: [original, mention, earlier, elsewhere, longer] });
    assert.deepEqual(byNumber(model, 1).revertedBy, []);
  });

  it('flags a PR named as owner/repo#N from another repo', () => {
    const original = pr('2026-03-05', { number: 1 });
    const revert = pr('2026-03-07', { number: 4, repo: 'acme/other', title: 'Revert "x"', quality: quality({ body: 'Reverts acme/app#1' }) });
    const model = analyze({ config, todayDate: '2026-03-20', prs: [original, revert] });
    assert.deepEqual(byNumber(model, 1).revertedBy, ['acme/other#4']);
  });
});

describe('analyze: follow-ups', () => {
  it('flags a PR when a fix: PR touching the same files merges 14 days later, not 15', () => {
    const files = ['src/search.js', 'README.md'];
    const original = pr('2026-03-03', { number: 1, quality: quality({ files }) });
    const day14 = pr('2026-03-17', { number: 2, title: 'fix: search crash', quality: quality({ files: ['src/search.js'] }) });
    const other = pr('2026-03-04', { number: 3, quality: quality({ files }) });
    const day15 = pr('2026-03-18', { number: 4, title: 'fix(search): empty query', quality: quality({ files: ['src/search.js'] }) });
    const model = analyze({ config, todayDate: '2026-03-31', prs: [original, day14, other, day15] });
    assert.deepEqual(byNumber(model, 1).followUps, ['acme/app#2']);
    assert.deepEqual(byNumber(model, 3).followUps, ['acme/app#2', 'acme/app#4']);
  });

  it('flags a PR when a fix: PR names an issue the PR closes', () => {
    const original = pr('2026-03-03', { number: 1, quality: quality({ body: 'Closes #40', files: ['a.js'] }) });
    const byRef = pr('2026-03-05', { number: 2, title: 'fix: handle the #40 edge case', quality: quality({ files: ['b.js'] }) });
    const byUrl = pr('2026-03-06', {
      number: 3,
      title: 'fix!: redo it',
      quality: quality({ body: 'See https://github.com/acme/app/issues/40', files: ['c.js'] }),
    });
    const model = analyze({ config, todayDate: '2026-03-31', prs: [original, byRef, byUrl] });
    assert.deepEqual(byNumber(model, 1).followUps, ['acme/app#2', 'acme/app#3']);
  });

  it('does not flag on unrelated fix: PRs, non-fix PRs, other repos or earlier fixes', () => {
    const files = ['src/search.js'];
    const original = pr('2026-03-10', { number: 1, quality: quality({ body: 'Fixes #40', files }) });
    const unrelated = pr('2026-03-11', { number: 2, title: 'fix: other thing', quality: quality({ body: 'Closes #41', files: ['x.js'] }) });
    const notFix = pr('2026-03-12', { number: 3, title: 'feat: more search', quality: quality({ body: '#40', files }) });
    const otherRepo = pr('2026-03-12', { number: 4, repo: 'acme/other', title: 'fix: search', quality: quality({ files }) });
    const earlier = pr('2026-03-09', { number: 5, title: 'fix: search', quality: quality({ files }) });
    const prefixOnly = pr('2026-03-13', { number: 6, title: 'fixture cleanup', quality: quality({ files }) });
    const model = analyze({ config, todayDate: '2026-03-31', prs: [original, unrelated, notFix, otherRepo, earlier, prefixOnly] });
    assert.deepEqual(byNumber(model, 1).followUps, []);
  });
});

describe('analyze: a PR that is both reverted and followed up', () => {
  it('carries both flags', () => {
    const original = pr('2026-03-03', { number: 1, quality: quality({ files: ['src/search.js'] }) });
    const fix = pr('2026-03-04', { number: 2, title: 'fix: search crash', quality: quality({ files: ['src/search.js'] }) });
    const revert = pr('2026-03-06', { number: 3, title: 'Revert "Add search"', quality: quality({ body: 'Reverts #1' }) });
    const model = analyze({ config, todayDate: '2026-03-31', prs: [original, fix, revert] });
    assert.deepEqual(byNumber(model, 1).revertedBy, ['acme/app#3']);
    assert.deepEqual(byNumber(model, 1).followUps, ['acme/app#2']);
  });
});

describe('analyze: churn', () => {
  it('counts review rounds and failed CI check runs before merge, per PR', () => {
    const original = pr('2026-03-03', {
      number: 1,
      quality: quality({
        reviews: [
          { author: 'copilot-pull-request-reviewer', state: 'COMMENTED', submittedAt: '2026-03-03T11:10:00Z' },
          { author: 'me', state: 'COMMENTED', submittedAt: '2026-03-03T11:20:00Z' },
          { author: 'alice', state: 'CHANGES_REQUESTED', submittedAt: '2026-03-03T11:30:00Z' },
          { author: 'alice', state: 'APPROVED', submittedAt: '2026-03-03T11:50:00Z' },
          { author: 'alice', state: 'COMMENTED', submittedAt: '2026-03-03T13:00:00Z' },
          { author: 'bob', state: 'PENDING', submittedAt: null },
        ],
        failedChecks: [
          { name: 'test', conclusion: 'FAILURE', completedAt: '2026-03-03T11:15:00Z' },
          { name: 'lint', conclusion: 'TIMED_OUT', completedAt: '2026-03-03T11:40:00Z' },
          { name: 'test', conclusion: 'FAILURE', completedAt: '2026-03-03T12:30:00Z' },
        ],
      }),
    });
    const bare = pr('2026-03-04', { number: 2 });
    const model = analyze({ config, todayDate: '2026-03-31', prs: [original, bare] });
    assert.equal(byNumber(model, 1).reviewRounds, 3);
    assert.equal(byNumber(model, 1).failedChecks, 2);
    assert.equal(byNumber(model, 2).reviewRounds, null);
    assert.equal(byNumber(model, 2).failedChecks, null);
  });
});
