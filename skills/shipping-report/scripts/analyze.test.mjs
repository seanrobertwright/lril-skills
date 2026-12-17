import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { analyze } from './lib/analyze.mjs';

const config = { baseline: '2026-03-02', exclude: ['acme/sandbox'], timeZone: 'UTC' };

let next = 1;
function pr(createdAt, mergedAt, extra = {}) {
  const number = next++;
  const repo = extra.repo ?? 'acme/app';
  return {
    id: `${repo}#${number}`,
    repo,
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    createdAt,
    mergedAt,
    headRepo: repo,
    baseIsFork: false,
    baseParent: null,
    ...extra,
  };
}

describe('analyze', () => {
  it('counts merged PRs per ISO week, filling empty weeks with zero', () => {
    const model = analyze({
      config,
      todayDate: '2026-03-20',
      prs: [
        pr('2026-03-02T09:00:00Z', '2026-03-02T11:00:00Z'), // W10, 2 h
        pr('2026-03-03T00:00:00Z', '2026-03-04T00:00:00Z'), // W10, 24 h
        pr('2026-03-16T00:00:00Z', '2026-03-16T06:00:00Z'), // W12, 6 h
      ],
    });
    assert.deepEqual(model.weeks.map(({ week, start, merged, medianPrTimeHours }) => ({ week, start, merged, medianPrTimeHours })), [
      { week: '2026-W10', start: '2026-03-02', merged: 2, medianPrTimeHours: 13 },
      { week: '2026-W11', start: '2026-03-09', merged: 0, medianPrTimeHours: null },
      { week: '2026-W12', start: '2026-03-16', merged: 1, medianPrTimeHours: 6 },
    ]);
    assert.equal(model.totals.mergedPrs, 3);
    assert.equal(model.totals.medianPrTimeHours, 6);
    assert.deepEqual(model.range, { from: '2026-03-02', to: '2026-03-20', timeZone: 'UTC' });
  });

  it('buckets by the merge date in the configured time zone', () => {
    const prs = [pr('2026-03-08T20:00:00Z', '2026-03-09T03:00:00Z')]; // Monday UTC, Sunday in New York
    const utc = analyze({ config, todayDate: '2026-03-15', prs });
    const ny = analyze({ config: { ...config, timeZone: 'America/New_York' }, todayDate: '2026-03-15', prs });
    assert.equal(utc.prs[0].week, '2026-W11');
    assert.equal(ny.prs[0].week, '2026-W10');
    assert.equal(ny.prs[0].mergedDate, '2026-03-08');
  });

  it('leaves excluded repos and fork syncs out of every metric', () => {
    const model = analyze({
      config,
      todayDate: '2026-03-08',
      prs: [
        pr('2026-03-02T00:00:00Z', '2026-03-02T01:00:00Z'),
        pr('2026-03-02T00:00:00Z', '2026-03-03T00:00:00Z', { repo: 'Acme/Sandbox' }),
        pr('2026-03-02T00:00:00Z', '2026-03-05T00:00:00Z', {
          repo: 'me/fork',
          headRepo: 'me/fork',
          baseIsFork: true,
          baseParent: 'up/stream',
        }),
      ],
    });
    assert.equal(model.totals.mergedPrs, 1);
    assert.equal(model.totals.medianPrTimeHours, 1);
    assert.deepEqual(model.weeks.map((w) => w.merged), [1]);
    assert.deepEqual(model.prs.map((p) => p.repo), ['acme/app']);
    assert.equal(model.totals.dropped['excluded repo'], 1);
    assert.equal(model.totals.dropped['fork sync'], 1);
  });

  it('drops PRs outside the range and PRs with bad timestamps', () => {
    const model = analyze({
      config,
      todayDate: '2026-03-08',
      prs: [
        pr('2026-02-01T00:00:00Z', '2026-02-02T00:00:00Z'),
        pr('2026-03-02T00:00:00Z', 'garbage'),
        pr('2026-03-05T00:00:00Z', '2026-03-04T00:00:00Z'),
        pr('2026-03-02T00:00:00Z', '2026-03-02T02:00:00Z'),
      ],
    });
    assert.equal(model.totals.mergedPrs, 1);
    assert.equal(model.totals.dropped['outside range'], 1);
    assert.equal(model.totals.dropped['bad timestamp'], 2);
  });

  it('starts at the first merged PR when it is later than the baseline', () => {
    const model = analyze({
      config,
      todayDate: '2026-03-25',
      prs: [pr('2026-03-17T00:00:00Z', '2026-03-17T00:30:00Z')],
    });
    assert.equal(model.range.from, '2026-03-17');
    assert.deepEqual(model.weeks.map((w) => w.week), ['2026-W12', '2026-W13']);
  });

  it('lists PRs newest first', () => {
    const model = analyze({
      config,
      todayDate: '2026-03-20',
      prs: [pr('2026-03-02T00:00:00Z', '2026-03-03T00:00:00Z'), pr('2026-03-02T00:00:00Z', '2026-03-10T00:00:00Z')],
    });
    assert.deepEqual(model.prs.map((p) => p.mergedDate), ['2026-03-10', '2026-03-03']);
  });

  it('gives an empty, zeroed report for no PRs', () => {
    const model = analyze({ config, todayDate: '2026-03-04', prs: [] });
    assert.equal(model.totals.mergedPrs, 0);
    assert.equal(model.totals.medianPrTimeHours, null);
    assert.deepEqual(model.weeks.map((w) => w.merged), [0]);
  });

  describe('issue linkage', () => {
    const issue = (number, createdAt, extra = {}) => ({
      repo: 'acme/app',
      number,
      url: `https://github.com/acme/app/issues/${number}`,
      createdAt,
      reopenedAt: null,
      ...extra,
    });

    it('records every issue a PR closes and measures lead time from the earliest one opened', () => {
      const model = analyze({
        config,
        todayDate: '2026-03-08',
        prs: [
          pr('2026-03-04T00:00:00Z', '2026-03-05T00:00:00Z', {
            closingIssues: [issue(11, '2026-03-03T00:00:00Z'), issue(12, '2026-03-02T12:00:00Z')],
          }),
        ],
      });
      const [only] = model.prs;
      assert.deepEqual(
        only.issues.map((i) => i.number),
        [11, 12],
      );
      assert.equal(only.noIssue, false);
      assert.equal(only.leadTimeHours, 60); // issue 12 opened 2026-03-02 12:00, merged 2026-03-05 00:00
      assert.equal(only.prTimeHours, 24);
      assert.equal(model.totals.issueClosingPrs, 1);
      assert.equal(model.totals.noIssuePrs, 0);
      assert.equal(model.totals.medianLeadTimeHours, 60);
    });

    it('counts a PR closing no issue as shipped, labelled no issue', () => {
      const model = analyze({
        config,
        todayDate: '2026-03-08',
        prs: [
          pr('2026-03-02T00:00:00Z', '2026-03-02T05:00:00Z', { closingIssues: [] }),
          pr('2026-03-02T00:00:00Z', '2026-03-02T03:00:00Z'), // stored before linkage was collected
        ],
      });
      assert.equal(model.totals.mergedPrs, 2);
      assert.equal(model.totals.noIssuePrs, 2);
      assert.equal(model.totals.issueClosingPrs, 0);
      assert.equal(model.totals.medianLeadTimeHours, null);
      for (const p of model.prs) {
        assert.equal(p.noIssue, true);
        assert.deepEqual(p.issues, []);
        assert.equal(p.leadTimeHours, null);
      }
    });

    it('gives the issue-closing share and median lead time per week', () => {
      const model = analyze({
        config,
        todayDate: '2026-03-15',
        prs: [
          pr('2026-03-02T00:00:00Z', '2026-03-02T02:00:00Z', { closingIssues: [issue(1, '2026-03-01T00:00:00Z')] }), // lead 26 h
          pr('2026-03-03T00:00:00Z', '2026-03-03T04:00:00Z', { closingIssues: [issue(2, '2026-03-02T00:00:00Z')] }), // lead 28 h
          pr('2026-03-04T00:00:00Z', '2026-03-04T01:00:00Z', { closingIssues: [] }),
          pr('2026-03-05T00:00:00Z', '2026-03-05T01:00:00Z', { closingIssues: [] }),
        ],
      });
      assert.deepEqual(
        model.weeks.map(({ week, merged, issueClosingPrs, noIssuePrs, issueClosingShare, medianLeadTimeHours }) => ({
          week,
          merged,
          issueClosingPrs,
          noIssuePrs,
          issueClosingShare,
          medianLeadTimeHours,
        })),
        [
          { week: '2026-W10', merged: 4, issueClosingPrs: 2, noIssuePrs: 2, issueClosingShare: 0.5, medianLeadTimeHours: 27 },
          { week: '2026-W11', merged: 0, issueClosingPrs: 0, noIssuePrs: 0, issueClosingShare: null, medianLeadTimeHours: null },
        ],
      );
    });

    it('flags the PR that closed an issue later reopened', () => {
      const model = analyze({
        config,
        todayDate: '2026-03-15',
        prs: [
          pr('2026-03-03T00:00:00Z', '2026-03-04T00:00:00Z', {
            title: 'incomplete fix',
            closingIssues: [
              issue(5, '2026-03-01T00:00:00Z', { reopenedAt: '2026-03-09T00:00:00Z' }),
              issue(6, '2026-03-01T00:00:00Z'),
            ],
          }),
          // Reopened before this PR merged, then closed by it: the fix held.
          pr('2026-03-10T00:00:00Z', '2026-03-11T00:00:00Z', {
            title: 'real fix',
            closingIssues: [issue(7, '2026-03-01T00:00:00Z', { reopenedAt: '2026-03-05T00:00:00Z' })],
          }),
        ],
      });
      const byTitle = Object.fromEntries(model.prs.map((p) => [p.title, p]));
      assert.deepEqual(
        byTitle['incomplete fix'].issues.map((i) => [i.number, i.reopened]),
        [
          [5, true],
          [6, false],
        ],
      );
      assert.equal(byTitle['incomplete fix'].reopened, true);
      assert.equal(byTitle['real fix'].reopened, false);
      assert.equal(model.totals.reopenedPrs, 1);
    });
  });
});
