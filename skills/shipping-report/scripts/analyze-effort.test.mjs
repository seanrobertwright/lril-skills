import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { analyze } from './lib/analyze.mjs';

const config = { baseline: '2026-03-02', exclude: [], timeZone: 'UTC' };
const todayDate = '2026-03-15';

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
