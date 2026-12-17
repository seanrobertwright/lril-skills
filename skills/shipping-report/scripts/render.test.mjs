import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatHours, renderHtml, renderMarkdown, safeHref, TABLE_LIMIT } from './lib/render.mjs';

function model(prs = []) {
  return {
    range: { from: '2026-03-02', to: '2026-03-15', timeZone: 'UTC' },
    totals: { mergedPrs: prs.length, medianPrTimeHours: 5, weeks: 2, dropped: { 'excluded repo': 1, 'fork sync': 0 } },
    weeks: [
      { week: '2026-W10', start: '2026-03-02', merged: 3, medianPrTimeHours: 5 },
      { week: '2026-W11', start: '2026-03-09', merged: 0, medianPrTimeHours: null },
    ],
    prs,
  };
}

function prRow(extra) {
  return {
    id: 'acme/app#1',
    repo: 'acme/app',
    number: 1,
    title: 'Fix it',
    url: 'https://github.com/acme/app/pull/1',
    mergedAt: '2026-03-03T00:00:00Z',
    mergedDate: '2026-03-03',
    week: '2026-W10',
    prTimeHours: 5,
    ...extra,
  };
}

describe('renderHtml', () => {
  it('escapes a PR title holding markup', () => {
    const html = renderHtml(model([prRow({ title: '<img src=x onerror=alert(1)> & "q"' })]));
    assert.ok(!html.includes('<img src=x'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot;'));
  });

  it('does not render a javascript: URL as a link', () => {
    const html = renderHtml(model([prRow({ title: 'Sneaky', url: 'javascript:alert(1)' })]));
    assert.ok(!html.includes('javascript:'));
    assert.ok(html.includes('<td>Sneaky</td>'));
  });

  it('links an https PR URL', () => {
    const html = renderHtml(model([prRow()]));
    assert.ok(html.includes('<a href="https://github.com/acme/app/pull/1" rel="noopener noreferrer">Fix it</a>'));
  });

  it('is self-contained: inline SVG, a CSP, no scripts or external assets', () => {
    const html = renderHtml(model([prRow()]));
    assert.match(html, /<svg class="chart"/);
    assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'sha256-/);
    assert.ok(!/<script/i.test(html));
    assert.ok(!/(src|href)="(?!https:\/\/github\.com)[^"]*:\/\//.test(html));
  });

  it('draws one bar per non-empty week with a readable tooltip', () => {
    const html = renderHtml(model());
    assert.ok(html.includes('<title>Week of 2026-03-02 (2026-W10): 3 merged</title>'));
    assert.ok(!html.includes('2026-W11): 0 merged</title>'));
  });

  it('caps the PR table', () => {
    const prs = Array.from({ length: TABLE_LIMIT + 5 }, (_, i) => prRow({ id: `acme/app#${i}`, number: i }));
    const html = renderHtml(model(prs));
    assert.equal(html.match(/<tr><td>2026-03-03<\/td>/g).length, TABLE_LIMIT);
    assert.ok(html.includes(`The ${TABLE_LIMIT} most recent of ${TABLE_LIMIT + 5}.`));
  });

  it('refuses an invalid model', () => {
    assert.throws(() => renderHtml({ range: {}, totals: {}, weeks: [], prs: [] }), /report model is not valid/);
  });
});

describe('renderMarkdown', () => {
  it('summarises merged PRs per week and median PR time', () => {
    const md = renderMarkdown(model([prRow()]), '/home/u/.productivity/reports/r.html');
    assert.match(md, /Merged PRs: \*\*1\*\* over 2 weeks/);
    assert.match(md, /Median PR time, opened to merged: \*\*5\.0 h\*\*/);
    assert.match(md, /\| 2026-W11 \| 2026-03-09 \| 0 \| — \|\n\| 2026-W10 \| 2026-03-02 \| 3 \| 5\.0 h \|/);
    assert.match(md, /Left out: 1 excluded repo/);
    assert.match(md, /Dashboard: `\/home\/u\/\.productivity\/reports\/r\.html`/);
  });
});

describe('helpers', () => {
  it('safeHref allows only http and https', () => {
    assert.equal(safeHref('https://x.test/a'), 'https://x.test/a');
    assert.equal(safeHref('JavaScript:alert(1)'), null);
    assert.equal(safeHref('data:text/html,hi'), null);
    assert.equal(safeHref('/relative'), null);
  });
  it('formats durations', () => {
    assert.equal(formatHours(0.5), '30 min');
    assert.equal(formatHours(5), '5.0 h');
    assert.equal(formatHours(72), '3.0 d');
    assert.equal(formatHours(null), '—');
  });
});
