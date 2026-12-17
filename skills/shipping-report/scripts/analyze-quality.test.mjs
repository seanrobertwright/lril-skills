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
