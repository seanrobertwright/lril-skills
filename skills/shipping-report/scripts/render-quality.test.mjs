import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { renderHtml, renderMarkdown } from './lib/render.mjs';

function rates(extra) {
  return {
    merged: 0,
    reverted: 0,
    followedUp: 0,
    revertRate: null,
    followUpRate: null,
    reopened: 0,
    reopenRate: null,
    humanTouchUps: 0,
    touchUpsPerPr: null,
    detailed: 0,
    reviewRounds: 0,
    failedChecks: 0,
    reviewRoundsPerPr: null,
    failedChecksPerPr: null,
    ...extra,
  };
}

const noChannels = { factory: 0, archon: 0, cloud: 0, quay: 0, terminal: 0, local: 0 };

function model(quality) {
  return {
    range: { from: '2026-03-02', to: '2026-03-15', timeZone: 'UTC' },
    totals: { mergedPrs: 4, medianPrTimeHours: 5, byChannel: { ...noChannels, archon: 3, local: 1 }, weeks: 2, dropped: {} },
    weeks: [
      { week: '2026-W10', start: '2026-03-02', merged: 4, medianPrTimeHours: 5, byChannel: { ...noChannels, archon: 3, local: 1 } },
      { week: '2026-W11', start: '2026-03-09', merged: 0, medianPrTimeHours: null, byChannel: { ...noChannels } },
    ],
    archon: { available: true, problem: null, matchRate: { repos: [], total: { completedRuns: 0, matchedRuns: 0, rate: null } } },
    prs: [],
    quality,
  };
}

const QUALITY = {
  followUpDays: 14,
  totals: rates({ merged: 4, reverted: 1, followedUp: 2, revertRate: 0.25, followUpRate: 0.5, reopened: 1, reopenRate: 0.25, humanTouchUps: 2, touchUpsPerPr: 0.5, detailed: 4, reviewRounds: 6, failedChecks: 3, reviewRoundsPerPr: 1.5, failedChecksPerPr: 0.75 }),
  weeks: [
    { week: '2026-W10', start: '2026-03-02', ...rates({ merged: 4, reverted: 1, followedUp: 2, revertRate: 0.25, followUpRate: 0.5, reopened: 1, reopenRate: 0.25, humanTouchUps: 2, touchUpsPerPr: 0.5, detailed: 4, reviewRounds: 6, failedChecks: 3, reviewRoundsPerPr: 1.5, failedChecksPerPr: 0.75 }) },
    { week: '2026-W11', start: '2026-03-09', ...rates({}) },
  ],
  channels: [
    { channel: 'archon', ...rates({ merged: 3, reverted: 1, followedUp: 1, revertRate: 1 / 3, followUpRate: 1 / 3, reopened: 1, reopenRate: 1 / 3, humanTouchUps: 2, touchUpsPerPr: 2 / 3, detailed: 3, reviewRounds: 6, failedChecks: 3, reviewRoundsPerPr: 2, failedChecksPerPr: 1 }) },
    { channel: 'local', ...rates({ merged: 1, followedUp: 1, revertRate: 0, followUpRate: 1, reopenRate: 0, touchUpsPerPr: 0, detailed: 1, reviewRoundsPerPr: 0, failedChecksPerPr: 0 }) },
  ],
};

describe('renderHtml: quality', () => {
  it('shows revert, follow-up, reopened, churn and touch-up rates per channel', () => {
    const html = renderHtml(model(QUALITY));
    assert.ok(html.includes('<h2>Quality</h2>'));
    assert.ok(
      html.includes('<tr><td>archon</td><td class="n">3 (3 inferred)</td><td class="n">33%</td><td class="n">33%</td><td class="n">33%</td><td class="n">2.0</td><td class="n">1.0</td><td class="n">0.7</td></tr>'),
    );
    assert.ok(
      html.includes('<tr><td>local</td><td class="n">1 (1 inferred)</td><td class="n">0%</td><td class="n">100%</td><td class="n">0%</td><td class="n">0.0</td><td class="n">0.0</td><td class="n">0.0</td></tr>'),
    );
  });

  it('marks each channel row\'s merged figure as stamped or inferred', () => {
    const stamped = model(QUALITY);
    stamped.totals.stampedByChannel = { ...noChannels, archon: 2 };
    const html = renderHtml(stamped);
    assert.ok(html.includes('<tr><td>archon</td><td class="n">3 (2 stamped, 1 inferred)</td>'));
    assert.ok(html.includes('<tr><td>local</td><td class="n">1 (1 inferred)</td>'));
  });

  it('shows the same rates per week, newest first, with a dash where there is nothing to rate', () => {
    const html = renderHtml(model(QUALITY));
    const w11 = '<tr><td>2026-W11</td><td>2026-03-09</td><td class="n">0</td><td class="n">—</td><td class="n">—</td><td class="n">—</td><td class="n">—</td><td class="n">—</td><td class="n">—</td></tr>';
    const w10 = '<tr><td>2026-W10</td><td>2026-03-02</td><td class="n">4</td><td class="n">25%</td><td class="n">50%</td><td class="n">25%</td><td class="n">1.5</td><td class="n">0.8</td><td class="n">0.5</td></tr>';
    assert.ok(html.includes(w11));
    assert.ok(html.indexOf(w11) < html.indexOf(w10));
  });

  it('states the follow-up window', () => {
    assert.match(renderHtml(model(QUALITY)), /fix: PR within 14 days/);
  });

  it('charts reopened issues and human touch-ups per week', () => {
    const html = renderHtml(model(QUALITY));
    assert.ok(html.includes('<h3>Closed issue reopened per week</h3>'));
    assert.ok(html.includes('<h3>Human touch-ups per PR per week</h3>'));
    assert.match(html, /Human touch-ups: terminal or Quay commits on a factory, archon or cloud PR/);
  });

  it('escapes channel names', () => {
    const hostile = { ...QUALITY, channels: [{ channel: '<b>x</b>', ...rates({ merged: 1 }) }] };
    const html = renderHtml(model(hostile));
    assert.ok(!html.includes('<b>x</b>'));
    assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;'));
  });

  it('refuses a quality section of the wrong shape', () => {
    assert.throws(() => renderHtml(model({ weeks: 'no' })), /report model is not valid/);
  });
});

describe('renderMarkdown: quality', () => {
  it('summarises the quality totals in one line', () => {
    const md = renderMarkdown(model(QUALITY), null);
    assert.match(md, /- Quality: 25% reverted, 50% followed up by a fix within 14 days, 1\.5 review rounds and 0\.8 failed CI runs per PR/);
  });
});
