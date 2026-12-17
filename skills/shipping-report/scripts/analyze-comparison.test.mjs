import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { analyze } from './lib/analyze.mjs';

const config = { baseline: '2026-09-28', exclude: [], timeZone: 'UTC' };
const ARCHON = { name: 'Archon adopted', date: '2026-10-09', channel: 'archon' };
const FACTORY = { name: 'Software Factory adopted', date: null, channel: 'factory' };

let next = 1;
function pr(mergedAt, extra = {}) {
  const number = next++;
  const repo = extra.repo ?? 'acme/app';
  return {
    id: `${repo}#${number}`,
    repo,
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    createdAt: mergedAt.replace(/T\d\d/, 'T00'),
    mergedAt,
    headRepo: repo,
    baseIsFork: false,
    baseParent: null,
    ...extra,
  };
}

describe('analyze: events', () => {
  it('puts each dated event in the range on the model with its week, and leaves undated ones out', () => {
    const model = analyze({
      config,
      todayDate: '2026-10-25',
      prs: [],
      events: [ARCHON, FACTORY, { name: 'Before the range', date: '2026-09-01', channel: null }],
    });
    assert.deepEqual(model.events, [{ name: 'Archon adopted', date: '2026-10-09', week: '2026-W41', channel: 'archon' }]);
  });

  it('shows the factory entry once it is given a date', () => {
    const model = analyze({
      config,
      todayDate: '2026-10-25',
      prs: [],
      events: [ARCHON, { ...FACTORY, date: '2026-10-20' }],
    });
    assert.deepEqual(
      model.events.map((e) => [e.name, e.week]),
      [
        ['Archon adopted', '2026-W41'],
        ['Software Factory adopted', '2026-W43'],
      ],
    );
  });
});

/** A commit stamped with a channel by the stamp hook. */
const stamped = (channel) => ({ commits: [{ trailers: [{ key: 'Shipped-Via', value: channel }] }] });

describe('analyze: same-period comparison', () => {
  // ISO weeks: W40 starts 2026-09-28, W41 2026-10-05 (holds the adoption, a Friday),
  // W42 2026-10-12, W43 2026-10-19.
  const prs = () => [
    pr('2026-09-30T10:00:00Z'), // W40, before adoption
    pr('2026-10-10T10:00:00Z', stamped('archon')), // W41, after adoption but in a week that started before it
    pr('2026-10-13T10:00:00Z', stamped('archon')), // W42
    pr('2026-10-14T10:00:00Z'), // W42
    pr('2026-10-20T10:00:00Z'), // W43
  ];

  it('uses only the weeks that start on or after the Archon adoption date', () => {
    const model = analyze({ config, todayDate: '2026-10-25', prs: prs(), events: [ARCHON] });
    const { comparison } = model;
    assert.equal(comparison.since, '2026-10-09');
    assert.deepEqual(comparison.weeks, ['2026-W42', '2026-W43']);
    assert.deepEqual(
      comparison.channels.map(({ channel, merged, perWeek }) => ({ channel, merged, perWeek })),
      [
        { channel: 'archon', merged: 1, perWeek: 0.5 },
        { channel: 'local', merged: 2, perWeek: 1 },
      ],
    );
    assert.equal(comparison.total.merged, 3);
  });

  it('carries each channel’s cycle time, quality and leverage over those weeks only', () => {
    const model = analyze({
      config,
      todayDate: '2026-10-25',
      prs: prs(),
      events: [ARCHON],
      sessions: [
        { cwd: 'E:/app', timestamps: ['2026-10-06T09:00:00Z', '2026-10-06T11:00:00Z'] }, // W41: not counted
        { cwd: 'E:/app', timestamps: ['2026-10-13T09:00:00Z', '2026-10-13T09:20:00Z', '2026-10-13T09:40:00Z', '2026-10-13T10:00:00Z'] },
      ],
      archonRuns: [
        { id: 'early', repo: 'acme/app', workflow: 'x:implement', status: 'completed', startedAt: '2026-10-09T10:00:00Z', tokens: { input: 900, output: 100 } },
        { id: 'late', repo: 'acme/app', workflow: 'x:implement', status: 'failed', startedAt: '2026-10-13T08:00:00Z', tokens: { input: 400, output: 100 } },
      ],
    });
    const archon = model.comparison.channels.find((c) => c.channel === 'archon');
    const local = model.comparison.channels.find((c) => c.channel === 'local');
    assert.equal(archon.medianPrTimeHours, 10);
    assert.equal(archon.revertRate, 0);
    assert.equal(model.comparison.handsOnHours, 1);
    assert.equal(archon.prsPerHandsOnHour, 1);
    assert.equal(local.prsPerHandsOnHour, 2);
    assert.equal(archon.tokensPerPr, 500);
    assert.equal(local.tokensPerPr, null);
  });

  it('starts where the archon entry in events.yaml says', () => {
    const model = analyze({ config, todayDate: '2026-10-25', prs: prs(), events: [{ ...ARCHON, date: '2026-10-19' }] });
    assert.equal(model.comparison.since, '2026-10-19');
    assert.deepEqual(model.comparison.weeks, ['2026-W43']);
  });

  it('has no weeks when the report ends before Archon was adopted', () => {
    const model = analyze({ config, todayDate: '2026-10-08', prs: prs().slice(0, 1), events: [ARCHON] });
    assert.deepEqual(model.comparison.weeks, []);
    assert.deepEqual(model.comparison.channels, []);
  });
});
