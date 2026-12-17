import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { analyze } from './lib/analyze.mjs';

const config = { baseline: '2026-03-02', exclude: [], timeZone: 'UTC' };
const todayDate = '2026-03-15';

let next = 1;
/** A stored PR in acme/app merged at noon UTC on `mergedDate`. */
function pr(mergedDate, extra = {}) {
  const number = next++;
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

/** A PR whose head branch an Archon-worktree transcript was on, so it is inferred archon. */
function archonPr(mergedDate) {
  return pr(mergedDate, { headRef: 'feat/archon-work' });
}
const archonTranscripts = [{ cwd: '/home/me/.archon/workspaces/acme/app/worktrees/feat/archon-work', branches: ['feat/archon-work'] }];

/** An Archon run as the Archon reader returns it. */
function run(status, startedAt, tokens, costUsd, extra = {}) {
  return {
    id: `run-${next++}`,
    repo: 'acme/app',
    workflow: 'octo/lril-sdlc:implement',
    status,
    outcome: status === 'completed' ? 'succeeded' : null,
    ticket: null,
    startedAt,
    finishedAt: null,
    tokens,
    costUsd,
    ...extra,
  };
}
const tok = (input, output) => ({ input, output, cacheRead: 0, cacheWrite: 0 });

/** A session file's activity as the transcript reader returns it. */
function session(cwd, ...timestamps) {
  return { file: `${cwd}/s.jsonl`, cwd, timestamps };
}

/** Timestamps on 2026-03-03 at the given UTC times of day. */
function at(...times) {
  return times.map((t) => `2026-03-03T${t}:00Z`);
}

describe('analyze: hands-on hours', () => {
  it('joins two sessions across a 29-minute gap but not across a 31-minute gap', () => {
    const joined = analyze({
      config,
      todayDate,
      prs: [],
      sessions: [session('E:\\app', ...at('10:00', '10:15', '10:30'), ...at('10:59', '11:14', '11:29'))],
    });
    // 10:00-10:30, a 29-minute gap, 10:59-11:29: one session of 89 minutes.
    assert.equal(joined.effort.sessions, 1);
    assert.equal(joined.effort.handsOnHours, 89 / 60);

    const split = analyze({
      config,
      todayDate,
      prs: [],
      sessions: [session('E:\\app', ...at('10:00', '10:15', '10:30'), ...at('11:01', '11:16', '11:31'))],
    });
    // 10:00-10:30, a 31-minute gap, 11:01-11:31: two sessions of 30 minutes each.
    assert.equal(split.effort.sessions, 2);
    assert.equal(split.effort.handsOnHours, 1);
    assert.equal(split.effort.gapMinutes, 30);
  });

  it('adds no hours for sessions in Archon worktree paths', () => {
    const archonCwd = 'C:\\Users\\me\\.archon\\workspaces\\acme\\app\\worktrees\\feat\\issue-5';
    const model = analyze({
      config,
      todayDate,
      prs: [],
      sessions: [
        session('E:\\app', ...at('10:00', '10:20')),
        session(archonCwd, ...at('10:20', '10:40', '11:00', '11:20')),
        session('/home/me/.archon/workspaces/acme/app/worktrees/feat/issue-6', ...at('12:00', '13:00')),
      ],
    });
    assert.equal(model.effort.handsOnHours, 20 / 60);
    assert.equal(model.effort.sessions, 1);
  });

  it('counts two sessions open at the same time once', () => {
    const model = analyze({
      config,
      todayDate,
      prs: [],
      sessions: [session('E:\\app', ...at('10:00', '10:20', '10:40')), session('E:\\other', ...at('10:10', '10:30', '11:00'))],
    });
    assert.equal(model.effort.handsOnHours, 1);
    assert.equal(model.effort.sessions, 1);
  });

  it('counts only timestamps from the baseline to today in the report time zone', () => {
    const model = analyze({
      config: { ...config, timeZone: 'America/New_York' },
      todayDate,
      prs: [],
      sessions: [
        session('E:\\app', '2026-03-02T04:00:00Z', '2026-03-02T04:10:00Z'), // still March 1 in New York
        session('E:\\app', '2026-03-02T06:00:00Z', '2026-03-02T06:10:00Z'), // March 2
        session('E:\\app', '2026-03-16T03:00:00Z', '2026-03-16T03:10:00Z'), // March 15
        session('E:\\app', '2026-03-16T05:00:00Z', '2026-03-16T05:10:00Z'), // March 16, after today
        session('E:\\app', 'not a time'),
      ],
    });
    assert.equal(model.effort.handsOnHours, 20 / 60);
    assert.equal(model.effort.sessions, 2);
  });
});

describe('analyze: leverage and cost by channel', () => {
  const runs = [
    run('completed', '2026-03-03T09:00:00Z', tok(9000, 1000), 3),
    run('completed', '2026-03-04T09:00:00Z', tok(4000, 1000), 1.5),
    run('failed', '2026-03-05T09:00:00Z', tok(3000, 500), 1),
    run('cancelled', '2026-03-06T09:00:00Z', tok(1000, 500), 0.5),
    run('running', '2026-03-07T09:00:00Z', null, null),
    run('completed', '2026-03-07T09:00:00Z', tok(2000, 0), 0.25, { repo: null, workflow: 'active-probe' }),
    run('failed', '2026-03-01T09:00:00Z', tok(100000, 0), 50), // before the baseline
    run('completed', '2026-03-03T09:00:00Z', tok(100000, 0), 50, { repo: 'acme/sandbox' }), // excluded repo
    run('cancelled', 'not a time', tok(100000, 0), 50), // cannot be placed in the range
  ];
  const model = analyze({
    config: { ...config, exclude: ['acme/sandbox'] },
    todayDate,
    prs: [archonPr('2026-03-04'), archonPr('2026-03-05'), pr('2026-03-05'), pr('2026-03-06'), pr('2026-03-09'), pr('2026-03-10')],
    archonRuns: runs,
    transcripts: archonTranscripts,
    sessions: [session('E:\\app', ...at('10:00', '10:20', '10:40', '11:00')), session('E:\\app', '2026-03-10T09:00:00Z', '2026-03-10T09:20:00Z', '2026-03-10T09:40:00Z', '2026-03-10T10:00:00Z')],
  });
  const row = (channel) => model.effort.channels.find((c) => c.channel === channel);

  it('gives merged PRs per hands-on hour for every channel and in total', () => {
    assert.equal(model.effort.handsOnHours, 2);
    assert.deepEqual(model.effort.channels.map((c) => c.channel), ['factory', 'archon', 'cloud', 'quay', 'terminal', 'local']);
    assert.equal(row('archon').merged, 2);
    assert.equal(row('archon').prsPerHandsOnHour, 1);
    assert.equal(row('local').merged, 4);
    assert.equal(row('local').prsPerHandsOnHour, 2);
    assert.equal(row('cloud').prsPerHandsOnHour, 0);
    assert.equal(model.effort.total.merged, 6);
    assert.equal(model.effort.total.prsPerHandsOnHour, 3);
  });

  it('charges the archon channel every Archon run in range, failed and cancelled ones included', () => {
    // 10000 + 5000 + 3500 + 1500 + 2000 tokens (input plus output) over 2 merged archon PRs.
    assert.equal(row('archon').tokens, 22000);
    assert.equal(row('archon').tokensPerPr, 11000);
    // No other channel has a token record.
    assert.equal(row('local').tokens, null);
    assert.equal(row('local').tokensPerPr, null);
    // Over all channels, the recorded tokens; no per-PR figure, because four of the merged PRs
    // are in a channel with no token record, and counting them as zero would understate the cost.
    assert.equal(model.effort.total.tokens, 22000);
    assert.equal(model.effort.total.tokensPerPr, null);
  });

  it('gives a per-PR token figure over all channels when every merged PR has a token record', () => {
    const archonOnly = analyze({
      config: { ...config, exclude: ['acme/sandbox'] },
      todayDate,
      prs: [archonPr('2026-03-04'), archonPr('2026-03-05')],
      archonRuns: runs,
      transcripts: archonTranscripts,
    });
    assert.equal(archonOnly.effort.total.tokens, 22000);
    assert.equal(archonOnly.effort.total.tokensPerPr, 11000);
  });

  it('gives the Archon wasted-run rate and its API-equivalent cost', () => {
    assert.deepEqual(model.effort.archon, {
      available: true,
      runs: 5, // three completed, one failed, one cancelled; the running run has no outcome yet
      wastedRuns: 2,
      wastedRate: 2 / 5,
      tokens: 22000,
      wastedTokens: 5000,
      costUsd: 6.25,
      costPerPrUsd: 3.125,
    });
  });

  it('has no rates where there is nothing to divide by', () => {
    const empty = analyze({ config, todayDate, prs: [pr('2026-03-04')] });
    assert.equal(empty.effort.handsOnHours, 0);
    assert.equal(empty.effort.total.prsPerHandsOnHour, null);
    assert.equal(empty.effort.channels.find((c) => c.channel === 'archon').tokensPerPr, null);
    assert.deepEqual(empty.effort.archon, {
      available: true,
      runs: 0,
      wastedRuns: 0,
      wastedRate: null,
      tokens: 0,
      wastedTokens: 0,
      costUsd: 0,
      costPerPrUsd: null,
    });
  });

  it('reports no Archon tokens or cost when Archon could not be read', () => {
    const unread = analyze({ config, todayDate, prs: [pr('2026-03-04')], archonProblem: 'archon is not installed' });
    assert.equal(unread.effort.channels.find((c) => c.channel === 'archon').tokens, null);
    assert.deepEqual(unread.effort.archon, {
      available: false,
      runs: null,
      wastedRuns: null,
      wastedRate: null,
      tokens: null,
      wastedTokens: null,
      costUsd: null,
      costPerPrUsd: null,
    });
  });
});
