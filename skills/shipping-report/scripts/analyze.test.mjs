import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { analyze } from './lib/analyze.mjs';
import { DEFAULT_LINE_COUNT_EXCLUDE } from './lib/globs.mjs';

const config = { baseline: '2026-03-02', exclude: ['acme/sandbox'], timeZone: 'UTC', lineCountExclude: [...DEFAULT_LINE_COUNT_EXCLUDE] };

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

describe('inferred channels', () => {
  const today = '2026-12-20';
  const merged = (extra = {}) => pr('2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z', extra);

  it('labels a PR with no signal local, inferred', () => {
    const model = analyze({ config, todayDate: today, prs: [merged()], archonRuns: [], transcripts: [] });
    assert.equal(model.prs[0].channel, 'local');
    assert.equal(model.prs[0].confidence, 'inferred');
  });

  const trailer = (key, value) => ({ trailers: [{ key, value }] });

  it('labels a PR cloud when a commit carries a claude.ai/code session trailer', () => {
    const model = analyze({
      config,
      todayDate: today,
      prs: [
        merged({ commits: [trailer('Co-Authored-By', 'Claude'), trailer('Claude-Session', 'https://claude.ai/code/session_01AbC')] }),
        merged({ commits: [trailer('Claude-Session', 'claude.ai/code/session_02')] }),
        merged({ commits: [trailer('Claude-Session', 'https://example.com/code/x')] }),
      ],
    });
    assert.deepEqual(model.prs.map((p) => p.channel), ['cloud', 'cloud', 'local']);
    assert.ok(model.prs.every((p) => p.confidence === 'inferred'));
  });

  it('labels a PR archon when a transcript in an Archon worktree of its repo was on its head branch', () => {
    const transcripts = [
      { cwd: 'C:\\Users\\me\\.archon\\workspaces\\acme\\App\\worktrees\\ticket-5', branches: ['ticket-5'] },
      { cwd: '/home/me/.archon/workspaces/acme/app/worktrees/feat/x', branches: ['main', 'feat/x'] },
      { cwd: 'E:\\Projects\\app', branches: ['local-only'] },
      { cwd: '/home/me/.archon/workspaces/acme/other/worktrees/elsewhere', branches: ['elsewhere'] },
    ];
    const model = analyze({
      config,
      todayDate: today,
      archonRuns: [],
      transcripts,
      prs: [
        merged({ headRef: 'ticket-5' }),
        merged({ headRef: 'feat/x', commits: [trailer('Claude-Session', 'https://claude.ai/code/s')] }),
        merged({ headRef: 'local-only' }), // a transcript on the branch, but not in an Archon worktree
        merged({ headRef: 'elsewhere' }), // an Archon worktree, but of another repo
      ],
    });
    assert.deepEqual(
      model.prs.map((p) => [p.number, p.channel]).sort((a, b) => a[0] - b[0]).map((x) => x[1]),
      ['archon', 'archon', 'local', 'local'],
    );
  });

  const archonRun = (extra = {}) => ({
    id: `run-${next++}`,
    repo: 'acme/app',
    workflow: 'octo/lril-sdlc:implement',
    status: 'completed',
    outcome: 'succeeded',
    ticket: 7,
    startedAt: '2026-11-30T10:00:00.000Z',
    finishedAt: '2026-11-30T11:00:00.000Z',
    tokens: null,
    costUsd: null,
    ...extra,
  });

  it('labels a PR archon when a completed Archon implement run in its repo had a ticket it closes', () => {
    const model = analyze({
      config,
      todayDate: today,
      transcripts: [],
      archonRuns: [archonRun({ ticket: 7 }), archonRun({ ticket: 8, repo: 'Acme/App' })],
      prs: [
        merged({ closingIssues: [{ repo: 'acme/app', number: 7 }] }),
        merged({ headRef: 'feat/issue-8' }), // closes nothing on record, but its branch names the ticket
        merged({ closingIssues: [{ repo: 'other/repo', number: 7 }] }), // same number, another repo
        merged({ headRef: 'feat/issue-80' }),
      ],
    });
    assert.deepEqual(
      [...model.prs].sort((a, b) => a.number - b.number).map((p) => [p.channel, p.inferredFrom]),
      [
        ['archon', 'archon run'],
        ['archon', 'archon run'],
        ['local', 'no signal'],
        ['local', 'no signal'],
      ],
    );
  });

  it('ignores Archon runs that are not completed implement runs, or started after the merge', () => {
    const closes7 = { closingIssues: [{ repo: 'acme/app', number: 7 }] };
    const runs = [
      archonRun({ status: 'failed' }),
      archonRun({ status: 'cancelled' }),
      archonRun({ workflow: 'octo/lril-sdlc:code-review' }),
      archonRun({ startedAt: '2026-12-03T00:00:00Z' }), // after the merge on 2026-12-02
      archonRun({ startedAt: null }),
      archonRun({ repo: 'acme/other' }),
    ];
    for (const run of runs) {
      const model = analyze({ config, todayDate: today, transcripts: [], archonRuns: [run], prs: [merged(closes7)] });
      assert.equal(model.prs[0].channel, 'local', JSON.stringify(run));
    }
    const model = analyze({
      config,
      todayDate: today,
      transcripts: [],
      archonRuns: [archonRun({ workflow: 'archon-implement' })],
      prs: [merged(closes7)],
    });
    assert.equal(model.prs[0].channel, 'archon');
  });

  it('applies the rules in order: Archon run, then Archon transcript, then cloud trailer', () => {
    const cloud = { commits: [trailer('Claude-Session', 'https://claude.ai/code/session_x')] };
    const transcripts = [{ cwd: '/u/.archon/workspaces/acme/app/worktrees/feat/issue-7', branches: ['feat/issue-7'] }];
    const model = analyze({
      config,
      todayDate: today,
      transcripts,
      archonRuns: [archonRun({ ticket: 7 })],
      prs: [
        merged({ ...cloud, closingIssues: [{ repo: 'acme/app', number: 7 }] }), // run and cloud: Archon wins
        merged({ ...cloud, headRef: 'feat/issue-7' }), // run, transcript and cloud: the run wins
      ],
    });
    const byNumber = Object.fromEntries(model.prs.map((p) => [p.number, [p.channel, p.inferredFrom]]));
    const numbers = model.prs.map((p) => p.number).sort((a, b) => a - b);
    assert.deepEqual(byNumber[numbers[0]], ['archon', 'archon run']);
    assert.deepEqual(byNumber[numbers[1]], ['archon', 'archon run']);

    const noRun = analyze({ config, todayDate: today, transcripts, archonRuns: [], prs: [merged({ ...cloud, headRef: 'feat/issue-7' })] });
    assert.deepEqual([noRun.prs[0].channel, noRun.prs[0].inferredFrom], ['archon', 'archon transcript']);

    const cloudOnly = analyze({ config, todayDate: today, transcripts: [], archonRuns: [], prs: [merged(cloud)] });
    assert.deepEqual([cloudOnly.prs[0].channel, cloudOnly.prs[0].inferredFrom], ['cloud', 'cloud trailer']);
  });

  it('splits merged PRs per week by channel', () => {
    const model = analyze({
      config,
      todayDate: '2026-12-13',
      transcripts: [],
      archonRuns: [archonRun({ ticket: 7 })],
      prs: [
        merged({ closingIssues: [{ repo: 'acme/app', number: 7 }] }), // W49, archon
        merged({ commits: [trailer('Claude-Session', 'https://claude.ai/code/s')] }), // W49, cloud
        merged(), // W49, local
        pr('2026-12-07T00:00:00Z', '2026-12-08T00:00:00Z'), // W50, local
      ],
    });
    const none = { factory: 0, archon: 0, cloud: 0, quay: 0, terminal: 0, local: 0 };
    assert.deepEqual(
      model.weeks.map((w) => [w.week, w.byChannel]),
      [
        ['2026-W49', { ...none, archon: 1, cloud: 1, local: 1 }],
        ['2026-W50', { ...none, local: 1 }],
      ],
    );
    assert.deepEqual(model.totals.byChannel, { ...none, archon: 1, cloud: 1, local: 2 });
  });

  it('reports the Archon match rate: completed implement runs matched to a merged PR, per repo', () => {
    const model = analyze({
      config,
      todayDate: today,
      transcripts: [],
      archonRuns: [
        archonRun({ ticket: 7 }), // matched
        archonRun({ ticket: 7 }), // a second run on the same ticket, also matched
        archonRun({ ticket: 9 }), // no PR closes #9
        archonRun({ ticket: null }), // no ticket, so never matched
        archonRun({ repo: 'acme/tool', ticket: 3 }), // matched
        archonRun({ repo: 'Acme/Sandbox', ticket: 1 }), // excluded repo
        archonRun({ status: 'failed', ticket: 9 }), // not completed
        archonRun({ workflow: 'octo/lril-sdlc:code-review' }), // not an implement run
        archonRun({ startedAt: '2026-02-01T00:00:00Z', ticket: 4 }), // before the baseline
        archonRun({ repo: null, ticket: 7 }), // no repo
      ],
      prs: [
        merged({ closingIssues: [{ repo: 'acme/app', number: 7 }] }),
        merged({ repo: 'acme/tool', headRef: 'feat/issue-3' }),
      ],
    });
    assert.deepEqual(model.archon, {
      available: true,
      problem: null,
      matchRate: {
        repos: [
          { repo: 'acme/app', completedRuns: 4, matchedRuns: 2, rate: 0.5 },
          { repo: 'acme/tool', completedRuns: 1, matchedRuns: 1, rate: 1 },
        ],
        total: { completedRuns: 5, matchedRuns: 3, rate: 0.6 },
      },
    });
  });

  it('says when Archon could not be read', () => {
    const model = analyze({ config, todayDate: today, prs: [], archonProblem: 'the archon command is not installed' });
    assert.deepEqual(model.archon, {
      available: false,
      problem: 'the archon command is not installed',
      matchRate: { repos: [], total: { completedRuns: 0, matchedRuns: 0, rate: null } },
    });
  });
});

describe('volume', () => {
  /** Volume detail as the GitHub reader stores it: PR totals plus the first files GitHub lists. */
  const volume = {
    commits: 3,
    additions: 1000,
    deletions: 200,
    changedFiles: 5,
    files: [
      { path: 'src/app.js', additions: 30, deletions: 5 },
      { path: 'package-lock.json', additions: 800, deletions: 120 },
      { path: 'src/__snapshots__/app.test.js.snap', additions: 60, deletions: 40 },
      { path: 'docs/guide.md', additions: 100, deletions: 30 },
      // The fifth changed file is missing from the list: its 10 additions and 5 deletions count.
    ],
  };

  it('leaves files matching the default globs out of line and file counts', () => {
    const model = analyze({ config, todayDate: '2026-03-08', prs: [pr('2026-03-02T00:00:00Z', '2026-03-02T01:00:00Z', { volume })] });
    assert.deepEqual(model.prs[0].volume, { commits: 3, additions: 140, deletions: 40, files: 3, excludedFiles: 2 });
  });

  it('uses the configured globs in place of the defaults', () => {
    const model = analyze({
      config: { ...config, lineCountExclude: ['docs/**'] },
      todayDate: '2026-03-08',
      prs: [pr('2026-03-02T00:00:00Z', '2026-03-02T01:00:00Z', { volume })],
    });
    assert.deepEqual(model.prs[0].volume, { commits: 3, additions: 900, deletions: 170, files: 4, excludedFiles: 1 });
    assert.deepEqual(model.lineCounts.exclude, ['docs/**']);
  });

  it('gives no volume for a PR whose detail was never read', () => {
    const model = analyze({ config, todayDate: '2026-03-08', prs: [pr('2026-03-02T00:00:00Z', '2026-03-02T01:00:00Z')] });
    assert.equal(model.prs[0].volume, null);
    assert.equal(model.lineCounts.measuredPrs, 0);
  });
});

describe('direct pushes', () => {
  /** A commit pushed straight to a default branch, as the GitHub push reader stores it. */
  function push(repo, sha, committedAt, message = `chore: ${sha}`) {
    return { id: `${repo}@${sha}`, repo, sha, committedAt, message, url: `https://github.com/${repo}/commit/${sha}` };
  }

  const prs = [
    pr('2026-03-02T00:00:00Z', '2026-03-02T05:00:00Z', {
      quality: { author: 'me', body: '', mergeCommit: 'aaaa1111', files: ['a.js'], commitMessages: [], reviews: [], failedChecks: [] },
    }),
    pr('2026-03-09T00:00:00Z', '2026-03-10T00:00:00Z'),
  ];

  it('reports direct pushes in their own bucket and changes no PR metric', () => {
    const pushes = [
      push('acme/app', 'b1', '2026-03-03T10:00:00Z', 'fix: typo\n\nbody'),
      push('acme/app', 'b2', '2026-03-10T10:00:00Z'),
      push('acme/tool', 'c1', '2026-03-11T10:00:00Z'),
    ];
    const without = analyze({ config, todayDate: '2026-03-15', prs });
    const withPushes = analyze({ config, todayDate: '2026-03-15', prs, pushes });
    for (const key of ['range', 'totals', 'weeks', 'prs', 'quality', 'archon', 'lineCounts']) {
      assert.deepEqual(withPushes[key], without[key], `${key} must not change`);
    }
    assert.equal(withPushes.pushes.total, 3);
    assert.deepEqual(withPushes.pushes.weeks.map(({ week, start, pushes: n }) => ({ week, start, pushes: n })), [
      { week: '2026-W10', start: '2026-03-02', pushes: 1 },
      { week: '2026-W11', start: '2026-03-09', pushes: 2 },
    ]);
    assert.deepEqual(withPushes.pushes.repos, [
      { repo: 'acme/app', pushes: 2 },
      { repo: 'acme/tool', pushes: 1 },
    ]);
    assert.deepEqual(withPushes.pushes.recent[2], {
      id: 'acme/app@b1',
      repo: 'acme/app',
      sha: 'b1',
      url: 'https://github.com/acme/app/commit/b1',
      title: 'fix: typo',
      committedAt: '2026-03-03T10:00:00Z',
      date: '2026-03-03',
    });
    assert.deepEqual(withPushes.pushes.recent.map((p) => p.id), ['acme/tool@c1', 'acme/app@b2', 'acme/app@b1']);
  });

  it("does not count a counted PR's merge commit as a direct push", () => {
    const model = analyze({ config, todayDate: '2026-03-15', prs, pushes: [push('acme/app', 'aaaa1111', '2026-03-02T05:00:00Z')] });
    assert.equal(model.pushes.total, 0);
    assert.equal(model.pushes.dropped['pull request merge'], 1);
    assert.equal(model.totals.mergedPrs, 2);
  });

  it('leaves out pushes to excluded repos, outside the range, or with a bad timestamp', () => {
    const model = analyze({
      config,
      todayDate: '2026-03-15',
      prs,
      pushes: [
        push('Acme/Sandbox', 'd1', '2026-03-03T10:00:00Z'),
        push('acme/app', 'd2', '2026-03-01T10:00:00Z'),
        push('acme/app', 'd3', '2026-03-16T10:00:00Z'),
        push('acme/app', 'd4', 'yesterday'),
      ],
    });
    assert.equal(model.pushes.total, 0);
    assert.deepEqual(model.pushes.dropped, { 'excluded repo': 1, 'pull request merge': 0, 'bad timestamp': 1, 'outside range': 2 });
    assert.deepEqual(model.totals.dropped, analyze({ config, todayDate: '2026-03-15', prs }).totals.dropped);
  });
});

describe('stamped channels', () => {
  const today = '2026-12-20';
  const merged = (extra = {}) => pr('2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z', extra);
  /** A commit whose message ends in these `Key: value` trailers. */
  const commit = (...pairs) => ({ trailers: pairs.map(([key, value]) => ({ key, value })) });
  const via = (channel, ...more) => commit(['Shipped-Via', channel], ...more);
  const only = (model) => model.prs[0];

  it('takes the highest-priority stamped channel among the commits: factory > archon > cloud > quay > terminal', () => {
    const cases = [
      [['terminal', 'quay'], 'quay'],
      [['quay', 'cloud', 'terminal'], 'cloud'],
      [['cloud', 'archon'], 'archon'],
      [['archon', 'factory', 'terminal'], 'factory'],
      [['terminal'], 'terminal'],
    ];
    for (const [channels, expected] of cases) {
      const model = analyze({ config, todayDate: today, prs: [merged({ commits: channels.map((c) => via(c)) })] });
      assert.equal(only(model).channel, expected, `commits stamped ${channels.join(', ')}`);
      assert.equal(only(model).confidence, 'stamped');
    }
  });

  it('falls back to inference for a PR whose commits carry no Shipped-Via trailer naming a known channel', () => {
    const cloudSession = ['Claude-Session', 'https://claude.ai/code/session_1'];
    const model = analyze({
      config,
      todayDate: today,
      prs: [
        merged({ number: 901, commits: [commit(cloudSession)] }),
        merged({ number: 902, commits: [via('somewhere-else'), commit()] }),
        merged({ number: 903 }),
      ],
    });
    const byNumber = Object.fromEntries(model.prs.map((p) => [p.number, [p.channel, p.confidence, p.inferredFrom]]));
    assert.deepEqual(byNumber[901], ['cloud', 'inferred', 'cloud trailer']);
    assert.deepEqual(byNumber[902], ['local', 'inferred', 'no signal']);
    assert.deepEqual(byNumber[903], ['local', 'inferred', 'no signal']);
  });

  it('records launched_from from the Shipped-Launched-From trailer of the commits that set the channel', () => {
    const model = analyze({
      config,
      todayDate: today,
      prs: [
        merged({ number: 911, commits: [via('archon', ['Shipped-Launched-From', 'quay']), via('archon')] }),
        merged({ number: 912, commits: [via('cloud')] }),
        merged({ number: 913, commits: [via('archon'), via('terminal', ['Shipped-Launched-From', 'quay'])] }),
        merged({ number: 914 }),
      ],
    });
    const byNumber = Object.fromEntries(model.prs.map((p) => [p.number, [p.channel, p.launchedFrom]]));
    assert.deepEqual(byNumber[911], ['archon', 'quay']);
    assert.deepEqual(byNumber[912], ['cloud', null]);
    assert.deepEqual(byNumber[913], ['archon', null]);
    assert.deepEqual(byNumber[914], ['local', null]);
  });

  it('labels a PR mixing archon and terminal commits archon, with one human touch-up per terminal commit', () => {
    const model = analyze({
      config,
      todayDate: today,
      prs: [merged({ commits: [via('archon'), via('terminal'), via('archon'), via('terminal'), commit()] })],
    });
    assert.equal(only(model).channel, 'archon');
    assert.equal(only(model).confidence, 'stamped');
    assert.equal(only(model).humanTouchUps, 2);
  });

  it('counts terminal and Quay commits as touch-ups only on agent-channel PRs', () => {
    const model = analyze({
      config,
      todayDate: today,
      prs: [
        merged({ number: 921, commits: [via('factory'), via('quay'), via('terminal')] }),
        merged({ number: 922, commits: [via('cloud'), via('quay')] }),
        merged({ number: 923, commits: [via('quay'), via('terminal'), via('terminal')] }),
        merged({ number: 924, commits: [via('terminal')] }),
        merged({ number: 925 }),
      ],
    });
    const byNumber = Object.fromEntries(model.prs.map((p) => [p.number, [p.channel, p.humanTouchUps]]));
    assert.deepEqual(byNumber[921], ['factory', 2]);
    assert.deepEqual(byNumber[922], ['cloud', 1]);
    assert.deepEqual(byNumber[923], ['quay', 0]);
    assert.deepEqual(byNumber[924], ['terminal', 0]);
    assert.deepEqual(byNumber[925], ['local', 0]);
    const none = { factory: 0, archon: 0, cloud: 0, quay: 0, terminal: 0, local: 0 };
    assert.deepEqual(model.totals.humanTouchUps, { ...none, factory: 2, cloud: 1 });
  });

  it('counts stamped PRs per channel, per week and in total, beside the channel counts', () => {
    const model = analyze({
      config,
      todayDate: '2026-12-13',
      prs: [
        merged({ commits: [via('archon')] }), // W49, archon, stamped
        merged({ commits: [commit(['Claude-Session', 'https://claude.ai/code/s'])] }), // W49, cloud, inferred
        merged({ commits: [via('cloud')] }), // W49, cloud, stamped
        pr('2026-12-07T00:00:00Z', '2026-12-08T00:00:00Z'), // W50, local, inferred
      ],
    });
    const none = { factory: 0, archon: 0, cloud: 0, quay: 0, terminal: 0, local: 0 };
    assert.deepEqual(
      model.weeks.map((w) => [w.week, w.byChannel, w.stampedByChannel]),
      [
        ['2026-W49', { ...none, archon: 1, cloud: 2 }, { ...none, archon: 1, cloud: 1 }],
        ['2026-W50', { ...none, local: 1 }, none],
      ],
    );
    assert.deepEqual(model.totals.stampedByChannel, { ...none, archon: 1, cloud: 1 });
    assert.equal(model.totals.stampedPrs, 2);
  });
});
