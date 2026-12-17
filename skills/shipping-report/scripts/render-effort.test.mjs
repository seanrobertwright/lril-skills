import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { renderHtml, renderMarkdown } from './lib/render.mjs';

const noChannels = { factory: 0, archon: 0, cloud: 0, quay: 0, terminal: 0, local: 0 };

const row = (channel, merged, prsPerHandsOnHour, tokens = null, tokensPerPr = null) => ({
  channel,
  merged,
  prsPerHandsOnHour,
  tokens,
  tokensPerPr,
});

const EFFORT = {
  gapMinutes: 30,
  handsOnHours: 2,
  sessions: 3,
  channels: [
    row('factory', 0, 0),
    row('archon', 3, 1.5, 4_500_000, 1_500_000),
    row('cloud', 0, 0),
    row('quay', 0, 0),
    row('terminal', 0, 0),
    row('local', 1, 0.5),
  ],
  total: { merged: 4, prsPerHandsOnHour: 2, tokens: 4_500_000, tokensPerPr: 1_125_000 },
  archon: {
    available: true,
    runs: 5,
    wastedRuns: 2,
    wastedRate: 0.4,
    tokens: 4_500_000,
    wastedTokens: 1_200_000,
    costUsd: 12.5,
    costPerPrUsd: 12.5 / 3,
  },
};

function model(effort = EFFORT) {
  return {
    range: { from: '2026-03-02', to: '2026-03-15', timeZone: 'UTC' },
    totals: { mergedPrs: 4, medianPrTimeHours: 5, byChannel: { ...noChannels, archon: 3, local: 1 }, weeks: 2, dropped: {} },
    weeks: [
      { week: '2026-W10', start: '2026-03-02', merged: 4, medianPrTimeHours: 5, byChannel: { ...noChannels, archon: 3, local: 1 } },
      { week: '2026-W11', start: '2026-03-09', merged: 0, medianPrTimeHours: null, byChannel: { ...noChannels } },
    ],
    archon: { available: true, problem: null, matchRate: { repos: [], total: { completedRuns: 0, matchedRuns: 0, rate: null } } },
    prs: [],
    effort,
  };
}

/** The leverage section of the dashboard, from its heading to the next h2. */
function leverageSection(html) {
  const start = html.indexOf('<h2>Leverage and cost</h2>');
  assert.notEqual(start, -1, 'the dashboard has a leverage section');
  const end = html.indexOf('<h2>', start + 1);
  return html.slice(start, end === -1 ? undefined : end);
}

/** The cells of the table row whose first cell is `label`. */
function cells(section, label) {
  const rowRe = new RegExp(`<tr><t[hd][^>]*>${label}</t[hd]>(.*?)</tr>`);
  const match = rowRe.exec(section);
  assert.ok(match, `a row for ${label}`);
  return [...match[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1]);
}

describe('renderHtml: leverage and cost', () => {
  it('shows merged PRs per hands-on hour and tokens per merged PR for each channel with PRs', () => {
    const section = leverageSection(renderHtml(model()));
    // Merged, merged PRs per hands-on hour, tokens, tokens per merged PR.
    assert.deepEqual(cells(section, 'archon'), ['3', '1.50', '4.5M', '1.5M']);
    assert.deepEqual(cells(section, 'local \\(terminal or Quay\\)'), ['1', '0.50', '—', '—']);
    assert.deepEqual(cells(section, 'All channels'), ['4', '2.00', '4.5M', '1.1M']);
    assert.doesNotMatch(section, /<td>cloud<\/td>/, 'a channel with no PRs and no tokens is left out');
    assert.match(section, /2\.0 h/, 'the hands-on hours');
    assert.match(section, /30 minutes/, 'the gap that joins sessions');
  });
});

/** Every dollar amount in `text`, with the words that follow it. */
function dollarFigures(text) {
  return [...text.matchAll(/\$\d[\d,]*(?:\.\d+)?(?:\s+[A-Za-z-]+)?/g)].map((m) => m[0]);
}

describe('dollar figures', () => {
  it('shows the Archon wasted-run rate and cost, each dollar figure labelled API-equivalent', () => {
    const section = leverageSection(renderHtml(model()));
    assert.match(section, /2 of 5 Archon runs \(40%\) were cancelled or failed/);
    assert.match(section, /1\.2M tokens/, 'the tokens spent on wasted runs');
    assert.deepEqual(dollarFigures(section), ['$12.50 API-equivalent', '$4.17 API-equivalent']);
  });

  it('labels every dollar figure on the dashboard and in chat API-equivalent', () => {
    const html = renderHtml(model());
    const markdown = renderMarkdown(model(), 'report.html');
    const figures = [...dollarFigures(html), ...dollarFigures(markdown)];
    assert.ok(figures.length >= 3, `dollar figures found: ${figures.join(', ')}`);
    for (const figure of figures) assert.match(figure, /API-equivalent$/);
  });

  it('says why there is no cost when Archon could not be read', () => {
    const unread = { ...EFFORT.archon, available: false };
    for (const key of Object.keys(unread)) if (key !== 'available') unread[key] = null;
    const section = leverageSection(renderHtml(model({ ...EFFORT, archon: unread })));
    assert.match(section, /Archon runs could not be read/);
    assert.deepEqual(dollarFigures(section), []);
  });
});

describe('renderMarkdown: leverage and cost', () => {
  it('gives hands-on hours, merged PRs per hands-on hour and tokens per merged PR by channel', () => {
    const markdown = renderMarkdown(model(), 'report.html');
    assert.match(markdown, /- Leverage: \*\*2\.00\*\* merged PRs per hands-on hour \(2\.0 h hands-on over 3 sessions\); archon 1\.50, local \(terminal or Quay\) 0\.50/);
    assert.match(
      markdown,
      /- Cost: \*\*1\.5M\*\* tokens per merged archon PR; 2 of 5 Archon runs \(40%\) cancelled or failed; \$12\.50 API-equivalent in all, \$4\.17 API-equivalent per merged archon PR/,
    );
  });
});

describe('validateModel: effort', () => {
  it('refuses an effort section of the wrong shape', () => {
    const bad = { ...EFFORT, handsOnHours: -1, channels: [row('archon', 3, 'fast')], total: null };
    assert.throws(() => renderHtml(model(bad)), (err) => {
      assert.match(err.message, /effort\.handsOnHours/);
      assert.match(err.message, /effort\.channels\[0\]\.prsPerHandsOnHour/);
      assert.match(err.message, /effort\.total/);
      return true;
    });
  });
});

describe('large figures', () => {
  it('keeps hands-on time in hours and groups the thousands of a dollar figure', () => {
    const big = { ...EFFORT, handsOnHours: 321.6, archon: { ...EFFORT.archon, costUsd: 5445.111 } };
    const html = renderHtml(model(big));
    assert.match(leverageSection(html), /Hands-on hours: 321\.6 h over 3 sessions/);
    assert.match(renderMarkdown(model(big)), /\(321\.6 h hands-on over 3 sessions\)/);
    assert.match(leverageSection(html), /\$5,445\.11 API-equivalent in all/);
  });
});
