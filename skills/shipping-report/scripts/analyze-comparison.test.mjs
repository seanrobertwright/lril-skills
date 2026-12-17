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

describe('analyze: Software Factory channel', () => {
  const run = (extra) => ({
    id: 'r1',
    repo: 'acme/app',
    workflow: 'octo/lril-sdlc:implement',
    pack: 'octo.lril-sdlc',
    status: 'completed',
    ticket: 5,
    startedAt: '2026-10-13T08:00:00Z',
    tokens: { input: 900, output: 100 },
    ...extra,
  });
  const closes5 = () => pr('2026-10-13T10:00:00Z', { closingIssues: [{ repo: 'acme/app', number: 5, createdAt: '2026-10-12T00:00:00Z' }] });

  it('has no runs while no matcher is set, and Archon runs stay archon', () => {
    const model = analyze({ config, todayDate: '2026-10-25', prs: [closes5()], events: [ARCHON], archonRuns: [run()] });
    assert.deepEqual(model.factory, { configured: false, runs: 0, mergedPrs: 0, stampedPrs: 0 });
    assert.equal(model.prs[0].channel, 'archon');
  });

  it('has no runs while the matcher matches nothing', () => {
    const factoryConfig = { ...config, factory: { workflows: ['*:factory-*'] } };
    const model = analyze({ config: factoryConfig, todayDate: '2026-10-25', prs: [closes5()], events: [ARCHON], archonRuns: [run()] });
    assert.deepEqual(model.factory, { configured: true, runs: 0, mergedPrs: 0, stampedPrs: 0 });
  });

  it('counts a run whose workflow matches as factory, and infers its PR as factory', () => {
    const factoryConfig = { ...config, factory: { workflows: ['*:factory-*'] } };
    const model = analyze({
      config: factoryConfig,
      todayDate: '2026-10-25',
      prs: [closes5()],
      events: [ARCHON],
      archonRuns: [run({ workflow: 'octo/sf:factory-build' }), run({ id: 'r2', ticket: 6, tokens: { input: 50, output: 50 } })],
    });
    assert.deepEqual(model.factory, { configured: true, runs: 1, mergedPrs: 1, stampedPrs: 0 });
    assert.equal(model.prs[0].channel, 'factory');
    assert.equal(model.prs[0].inferredFrom, 'factory run');
    const tokens = Object.fromEntries(model.effort.channels.map((c) => [c.channel, c.tokens]));
    assert.equal(tokens.factory, 1000);
    assert.equal(tokens.archon, 100);
    assert.equal(model.effort.archon.tokens, 1100, 'factory runs are still Archon runs');
    assert.equal(model.comparison.channels[0].channel, 'factory');
    const w42 = model.effort.weeks.find((w) => w.week === '2026-W42');
    assert.equal(w42.factoryTokens, 1000);
    assert.equal(w42.tokensPerFactoryPr, 1000);
    assert.equal(w42.archonTokens, 100);
    assert.equal(w42.tokensPerArchonPr, null);
  });

  it('has no weekly factory tokens while no run matches', () => {
    const model = analyze({ config, todayDate: '2026-10-25', prs: [closes5()], events: [ARCHON], archonRuns: [run()] });
    assert.ok(model.effort.weeks.every((w) => w.factoryTokens === null && w.tokensPerFactoryPr === null));
  });

  it('matches on the pack name too', () => {
    const factoryConfig = { ...config, factory: { packs: ['octo.lril-*'] } };
    const model = analyze({ config: factoryConfig, todayDate: '2026-10-25', prs: [], events: [ARCHON], archonRuns: [run()] });
    assert.equal(model.factory.runs, 1);
  });

  it('counts a stamped factory PR even with no runs', () => {
    const model = analyze({ config, todayDate: '2026-10-25', prs: [pr('2026-10-13T10:00:00Z', stamped('factory'))], events: [ARCHON] });
    assert.deepEqual(model.factory, { configured: false, runs: 0, mergedPrs: 1, stampedPrs: 1 });
  });
});

describe('analyze: weekly leverage series', () => {
  it('gives every week its hands-on hours, merged PRs per hands-on hour and archon tokens per merged archon PR', () => {
    const model = analyze({
      config,
      todayDate: '2026-10-18',
      prs: [pr('2026-09-29T10:00:00Z'), pr('2026-10-13T10:00:00Z', stamped('archon')), pr('2026-10-14T10:00:00Z', stamped('archon'))],
      sessions: [
        { cwd: 'E:/app', timestamps: ['2026-09-29T09:00:00Z', '2026-09-29T09:30:00Z'] }, // W40: a 30-minute gap is not joined, so two sessions of 0 h
        { cwd: 'E:/app', timestamps: ['2026-10-13T09:00:00Z', '2026-10-13T09:20:00Z', '2026-10-13T09:40:00Z', '2026-10-13T10:00:00Z'] }, // W42: 1 h
      ],
      archonRuns: [
        { id: 'a', repo: 'acme/app', workflow: 'x:implement', status: 'completed', startedAt: '2026-10-12T08:00:00Z', tokens: { input: 300, output: 100 } },
        { id: 'b', repo: 'acme/app', workflow: 'x:implement', status: 'failed', startedAt: '2026-10-06T08:00:00Z', tokens: { input: 50, output: 50 } },
      ],
    });
    assert.deepEqual(
      model.effort.weeks.map(({ week, handsOnHours, merged, prsPerHandsOnHour, archonTokens, tokensPerArchonPr }) => ({
        week,
        handsOnHours,
        merged,
        prsPerHandsOnHour,
        archonTokens,
        tokensPerArchonPr,
      })),
      [
        { week: '2026-W40', handsOnHours: 0, merged: 1, prsPerHandsOnHour: null, archonTokens: 0, tokensPerArchonPr: null },
        { week: '2026-W41', handsOnHours: 0, merged: 0, prsPerHandsOnHour: null, archonTokens: 100, tokensPerArchonPr: null },
        { week: '2026-W42', handsOnHours: 1, merged: 2, prsPerHandsOnHour: 2, archonTokens: 400, tokensPerArchonPr: 200 },
      ],
    );
  });
});

describe('analyze: reopened issues and human touch-ups', () => {
  // W42: an archon PR with one terminal touch-up whose closed issue was reopened, and a local PR.
  const prs = () => [
    pr('2026-10-13T10:00:00Z', {
      commits: [
        { trailers: [{ key: 'Shipped-Via', value: 'archon' }] },
        { trailers: [{ key: 'Shipped-Via', value: 'terminal' }] },
      ],
      closingIssues: [{ repo: 'acme/app', number: 9, createdAt: '2026-10-12T00:00:00Z', reopenedAt: '2026-10-15T00:00:00Z' }],
    }),
    pr('2026-10-14T10:00:00Z'),
  ];

  it('gives each week its reopened-issue rate and human touch-ups per PR', () => {
    const model = analyze({ config, todayDate: '2026-10-25', prs: prs(), events: [ARCHON] });
    const w42 = model.quality.weeks.find((w) => w.week === '2026-W42');
    assert.equal(w42.reopened, 1);
    assert.equal(w42.reopenRate, 0.5);
    assert.equal(w42.humanTouchUps, 1);
    assert.equal(w42.touchUpsPerPr, 0.5);
    const w43 = model.quality.weeks.find((w) => w.week === '2026-W43'); // none merged
    assert.equal(w43.reopenRate, null);
    assert.equal(w43.touchUpsPerPr, null);
  });

  it('compares channels on both over the same weeks', () => {
    const model = analyze({ config, todayDate: '2026-10-25', prs: prs(), events: [ARCHON] });
    const archon = model.comparison.channels.find((c) => c.channel === 'archon');
    const local = model.comparison.channels.find((c) => c.channel === 'local');
    assert.equal(archon.reopenRate, 1);
    assert.equal(archon.touchUpsPerPr, 1);
    assert.equal(local.reopenRate, 0);
    assert.equal(local.touchUpsPerPr, 0);
  });
});
