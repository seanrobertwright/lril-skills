import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { analyze } from './lib/analyze.mjs';
import { DEFAULT_LINE_COUNT_EXCLUDE } from './lib/globs.mjs';

const config = { baseline: '2026-03-02', exclude: [], timeZone: 'UTC', lineCountExclude: [...DEFAULT_LINE_COUNT_EXCLUDE] };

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

/** A revert commit found on a default branch, as the commit search reader stores it. */
function revertCommit(repo, sha, committedAt, message) {
  return { id: `${repo}@${sha}`, repo, sha, committedAt, message };
}

describe('analyze: revert commits pushed straight to a branch', () => {
  it('flags a PR that a later revert commit names by number or merge commit', () => {
    const byNumber1 = pr('2026-03-03', { number: 1, title: 'Add search (#1)' });
    const byOid = pr('2026-03-03', { number: 2, quality: quality({ mergeCommit: 'c45c68e82bd7cb9e3d70f7734de282cb3a86c1bf' }) });
    const commits = [
      revertCommit('acme/app', 'aaa1111', '2026-03-04T09:00:00Z', 'Revert "Add search (#1)"\n\nThis reverts commit 1234567.'),
      revertCommit('acme/app', 'bbb2222', '2026-03-04T10:00:00-05:00', 'Revert "x"\n\nThis reverts commit c45c68e82bd7cb9e3d70f7734de282cb3a86c1bf.'),
    ];
    const model = analyze({ config, todayDate: '2026-03-20', prs: [byNumber1, byOid], commits });
    assert.deepEqual(byNumber(model, 1).revertedBy, ['acme/app@aaa1111']);
    assert.deepEqual(byNumber(model, 2).revertedBy, ['acme/app@bbb2222']);
    assert.equal(model.quality.totals.revertRate, 1);
  });

  it('ignores a revert commit from before the merge, one that is not a revert, one in an excluded repo, and one already inside a counted PR', () => {
    const original = pr('2026-03-03', { number: 1 });
    const revertPr = pr('2026-03-05', {
      number: 2,
      title: 'Revert "PR 1"',
      quality: quality({
        body: 'Reverts #1',
        mergeCommit: 'ddd4444000000000000000000000000000000000',
        commitMessages: ['Revert "PR 1 (#1)"\n\nThis reverts commit 7654321.'],
      }),
    });
    const commits = [
      revertCommit('acme/app', 'aaa1111', '2026-03-02T09:00:00Z', 'Revert "PR 1 (#1)"\n\nThis reverts commit 1234567.'),
      revertCommit('acme/app', 'bbb2222', '2026-03-04T09:00:00Z', 'docs: mention #1'),
      revertCommit('acme/sandbox', 'ccc3333', '2026-03-04T09:00:00Z', 'Revert acme/app#1\n\nThis reverts commit 1234567.'),
      revertCommit('acme/app', 'ddd4444000000000000000000000000000000000', '2026-03-05T12:00:00Z', 'Revert "PR 1" (#2)\n\nThis reverts commit 1234567.'),
      revertCommit('acme/app', 'eee5555', '2026-03-05T11:00:00Z', 'Revert "PR 1 (#1)"\n\nThis reverts commit 7654321.'),
    ];
    const model = analyze({ config: { ...config, exclude: ['acme/sandbox'] }, todayDate: '2026-03-20', prs: [original, revertPr], commits });
    assert.deepEqual(byNumber(model, 1).revertedBy, ['acme/app#2']);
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

describe('analyze: quality rates', () => {
  const cloudCommits = [{ trailers: [{ key: 'Claude-Session', value: 'https://claude.ai/code/session_x' }] }];

  it('gives revert, follow-up and churn rates per week and per channel', () => {
    const prs = [
      // Channels come from inference: an Archon run for the PR's feat/issue-N branch, or a cloud
      // Claude-Session trailer; anything else is local.
      pr('2026-03-03', { number: 1, headRef: 'feat/issue-1', quality: quality({ files: ['a.js'], reviews: [{ author: 'x', state: 'COMMENTED', submittedAt: '2026-03-03T11:30:00Z' }] }) }),
      pr('2026-03-04', { number: 2, headRef: 'feat/issue-2', quality: quality({ files: ['b.js'], failedChecks: [{ name: 't', conclusion: 'FAILURE', completedAt: '2026-03-04T11:30:00Z' }] }) }),
      pr('2026-03-05', { number: 3, quality: quality({ files: ['c.js'] }) }), // no signal: local
      pr('2026-03-10', { number: 4, commits: cloudCommits, title: 'fix: a', quality: quality({ files: ['a.js'] }) }),
      pr('2026-03-11', { number: 5, commits: cloudCommits, title: 'Revert "b"', quality: quality({ body: 'Reverts #2' }) }),
      pr('2026-03-12', { number: 6, channel: 'nonsense' }), // a stored channel is not trusted, no detail: local
    ];
    const archonRuns = [1, 2].map((ticket) => ({
      id: `run-${ticket}`,
      workflow: 'octo/lril-sdlc:implement',
      repo: 'acme/app',
      status: 'completed',
      ticket,
      startedAt: '2026-03-02T08:00:00Z',
    }));
    const model = analyze({ config, todayDate: '2026-03-15', prs, archonRuns });
    const rates = (r) => ({
      merged: r.merged,
      reverted: r.reverted,
      followedUp: r.followedUp,
      revertRate: r.revertRate,
      followUpRate: r.followUpRate,
      detailed: r.detailed,
      reviewRoundsPerPr: r.reviewRoundsPerPr,
      failedChecksPerPr: r.failedChecksPerPr,
    });
    assert.deepEqual(model.quality.weeks.map((w) => ({ week: w.week, ...rates(w) })), [
      { week: '2026-W10', merged: 3, reverted: 1, followedUp: 1, revertRate: 1 / 3, followUpRate: 1 / 3, detailed: 3, reviewRoundsPerPr: 1 / 3, failedChecksPerPr: 1 / 3 },
      { week: '2026-W11', merged: 3, reverted: 0, followedUp: 0, revertRate: 0, followUpRate: 0, detailed: 2, reviewRoundsPerPr: 0, failedChecksPerPr: 0 },
    ]);
    assert.deepEqual(model.quality.channels.map((c) => ({ channel: c.channel, ...rates(c) })), [
      { channel: 'archon', merged: 2, reverted: 1, followedUp: 1, revertRate: 0.5, followUpRate: 0.5, detailed: 2, reviewRoundsPerPr: 0.5, failedChecksPerPr: 0.5 },
      { channel: 'cloud', merged: 2, reverted: 0, followedUp: 0, revertRate: 0, followUpRate: 0, detailed: 2, reviewRoundsPerPr: 0, failedChecksPerPr: 0 },
      { channel: 'local', merged: 2, reverted: 0, followedUp: 0, revertRate: 0, followUpRate: 0, detailed: 1, reviewRoundsPerPr: 0, failedChecksPerPr: 0 },
    ]);
    assert.equal(model.quality.totals.merged, 6);
    assert.equal(model.quality.totals.reverted, 1);
    assert.equal(model.quality.followUpDays, 14);
    assert.deepEqual(model.prs.map((p) => p.channel), ['local', 'cloud', 'cloud', 'local', 'archon', 'archon']);
  });

  it('gives null rates for a week with no merged PRs', () => {
    const model = analyze({ config, todayDate: '2026-03-15', prs: [pr('2026-03-12', { number: 1 })] });
    const empty = model.quality.weeks.find((w) => w.week === '2026-W10');
    assert.equal(empty, undefined); // range starts at the first merge
    const model2 = analyze({ config, todayDate: '2026-03-15', prs: [pr('2026-03-03', { number: 1 }), pr('2026-03-04', { number: 2 })] });
    const w11 = model2.quality.weeks.find((w) => w.week === '2026-W11');
    assert.equal(w11.merged, 0);
    assert.equal(w11.revertRate, null);
    assert.equal(w11.followUpRate, null);
    assert.equal(w11.reviewRoundsPerPr, null);
    assert.equal(model2.quality.weeks[0].reviewRoundsPerPr, null); // no detail fetched for either PR
  });
});
