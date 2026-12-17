import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatHours, renderHtml, renderMarkdown, safeHref, TABLE_LIMIT } from './lib/render.mjs';

const none = { factory: 0, archon: 0, cloud: 0, quay: 0, terminal: 0, local: 0 };

function model(prs = [], extra = {}) {
  return {
    range: { from: '2026-03-02', to: '2026-03-15', timeZone: 'UTC' },
    totals: {
      mergedPrs: prs.length,
      medianPrTimeHours: 5,
      byChannel: { ...none, archon: 2, local: 1 },
      issueClosingPrs: 2,
      noIssuePrs: 1,
      medianLeadTimeHours: 30,
      reopenedPrs: 1,
      weeks: 2,
      dropped: { 'excluded repo': 1, 'fork sync': 0 },
    },
    weeks: [
      {
        week: '2026-W10',
        start: '2026-03-02',
        merged: 3,
        medianPrTimeHours: 5,
        issueClosingPrs: 2,
        noIssuePrs: 1,
        issueClosingShare: 2 / 3,
        medianLeadTimeHours: 30,
        byChannel: { ...none, archon: 2, local: 1 },
      },
      {
        week: '2026-W11',
        start: '2026-03-09',
        merged: 0,
        medianPrTimeHours: null,
        issueClosingPrs: 0,
        noIssuePrs: 0,
        issueClosingShare: null,
        medianLeadTimeHours: null,
        byChannel: { ...none },
      },
    ],
    archon: {
      available: true,
      problem: null,
      matchRate: {
        repos: [
          { repo: 'acme/app', completedRuns: 4, matchedRuns: 2, rate: 0.5 },
          { repo: 'acme/<tool>', completedRuns: 1, matchedRuns: 1, rate: 1 },
        ],
        total: { completedRuns: 5, matchedRuns: 3, rate: 0.6 },
      },
    },
    prs,
    ...extra,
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
    channel: 'archon',
    inferredFrom: 'archon run',
    confidence: 'inferred',
    issues: [],
    noIssue: true,
    reopened: false,
    leadTimeHours: null,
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

  it('splits merged PRs per week by channel, with a legend of the channels present', () => {
    const html = renderHtml(model());
    assert.ok(html.includes('aria-label="Merged pull requests per week, by channel"'));
    assert.ok(html.includes('<rect class="bar ch-archon"'));
    assert.ok(html.includes('<title>Week of 2026-03-02 (2026-W10): 2 archon (2 inferred)</title>'));
    assert.ok(html.includes('<title>Week of 2026-03-02 (2026-W10): 1 local (terminal or Quay) (1 inferred)</title>'));
    assert.ok(!html.includes('<rect class="bar ch-cloud"'));
    assert.ok(!html.includes('<span class="sw ch-cloud">'));
    assert.match(html, /<ul class="legend">.*archon.*local \(terminal or Quay\).*<\/ul>/s);
    assert.match(html, /<th scope="col">archon<\/th><th scope="col">local \(terminal or Quay\)<\/th>/);
  });

  it('labels each PR with its channel and that the channel is inferred', () => {
    const html = renderHtml(model([prRow()]));
    assert.ok(html.includes('<td>archon <span class="note">(inferred from archon run)</span></td>'));
    const local = renderHtml(model([prRow({ channel: 'local', inferredFrom: 'no other signal' })]));
    assert.ok(local.includes('<td>local (terminal or Quay) <span class="note">(inferred from no other signal)</span></td>'));
  });

  describe('stamped and inferred channels', () => {
    const stamped = (base) =>
      model([prRow()], {
        totals: { ...base.totals, stampedByChannel: { ...none, archon: 1 }, stampedPrs: 1, humanTouchUps: { ...none, archon: 3 } },
        weeks: base.weeks.map((w) => (w.week === '2026-W10' ? { ...w, stampedByChannel: { ...none, archon: 1 } } : w)),
      });
    const html = renderHtml(stamped(model()));

    it('marks each channel figure in the weekly numbers and the chart as stamped or inferred', () => {
      assert.ok(html.includes('<td class="n">2 (1 stamped, 1 inferred)</td><td class="n">1 (1 inferred)</td>'));
      assert.ok(html.includes('<title>Week of 2026-03-02 (2026-W10): 2 archon (1 stamped, 1 inferred)</title>'));
      assert.ok(html.includes('<td class="n">0</td><td class="n">0</td>'), 'an empty week shows plain zeros');
    });

    it('shows a by-channel table of stamped, inferred and human touch-up counts', () => {
      assert.match(
        html,
        /<tr><td>archon<\/td><td class="n">2<\/td><td class="n">1<\/td><td class="n">1<\/td><td class="n">3<\/td><\/tr>/,
      );
      assert.match(
        html,
        /<tr><td>local \(terminal or Quay\)<\/td><td class="n">1<\/td><td class="n">0<\/td><td class="n">1<\/td><td class="n">0<\/td><\/tr>/,
      );
    });

    it('labels a stamped PR with its trailer, where it was launched from and its touch-ups', () => {
      const row = prRow({ confidence: 'stamped', inferredFrom: 'Shipped-Via trailer', launchedFrom: 'quay', humanTouchUps: 2 });
      const page = renderHtml(model([row]));
      assert.ok(
        page.includes('<td>archon <span class="note">(stamped by a Shipped-Via trailer; launched from quay; 2 human touch-ups)</span></td>'),
      );
    });

    it('marks the channel split in the chat summary', () => {
      const md = renderMarkdown(stamped(model()));
      assert.match(md, /- By channel: archon 2 \(1 stamped, 1 inferred\), local \(terminal or Quay\) 1 \(1 inferred\)/);
      assert.match(md, /- Human touch-ups on agent PRs: archon 3/);
    });
  });

  it('shows the Archon match rate per repo, escaping repo names', () => {
    const html = renderHtml(model());
    assert.ok(html.includes('<h2>Archon match rate</h2>'));
    assert.ok(html.includes('<tr><td>acme/app</td><td class="n">4</td><td class="n">2</td><td class="n">50%</td></tr>'));
    assert.ok(html.includes('<tr><td>acme/&lt;tool&gt;</td><td class="n">1</td><td class="n">1</td><td class="n">100%</td></tr>'));
    assert.ok(html.includes('<tr><th scope="row">All repos</th><td class="n">5</td><td class="n">3</td><td class="n">60%</td></tr>'));
  });

  it('says why the Archon match rate is missing when Archon could not be read', () => {
    const html = renderHtml(
      model([], {
        archon: {
          available: false,
          problem: 'archon <failed>',
          matchRate: { repos: [], total: { completedRuns: 0, matchedRuns: 0, rate: null } },
        },
      }),
    );
    assert.ok(html.includes('Archon runs could not be read (archon &lt;failed&gt;)'));
  });

  it('shows median lead time beside median PR time, and the issue-closing split', () => {
    const html = renderHtml(model([prRow()]));
    const tiles = html.slice(html.indexOf('<div class="tiles">'), html.indexOf('<h2>'));
    assert.match(tiles, /Median PR time \(opened to merged\)<\/div><div class="v">5\.0 h<\/div><\/div>\n<div class="tile"><div class="k">Median lead time \(issue opened to merged\)<\/div><div class="v">30\.0 h</);
    assert.match(tiles, /Issue-closing PRs<\/div><div class="v">2<\/div>/);
    assert.match(tiles, /No issue<\/div><div class="v">1<\/div>/);
    assert.match(tiles, /Closed issue reopened<\/div><div class="v">1<\/div>/);
  });

  it('charts the issue-closing share per week', () => {
    const html = renderHtml(model());
    assert.ok(html.includes('<h2>Issue-closing share per week</h2>'));
    assert.ok(html.includes('aria-label="Share of merged PRs per week that close an issue"'));
    assert.ok(html.includes('<title>Week of 2026-03-02 (2026-W10): 2 of 3 close an issue (67%), 1 no issue</title>'));
    assert.ok(html.includes('<td class="n">67%</td><td class="n">1</td><td class="n">30.0 h</td>'));
  });

  it('labels a PR with no linked issue "no issue"', () => {
    const html = renderHtml(model([prRow()]));
    assert.ok(html.includes('<td><span class="tag">no issue</span></td>'));
  });

  it('links the issues a PR closes, and flags one that was reopened', () => {
    const html = renderHtml(
      model([
        prRow({
          noIssue: false,
          reopened: true,
          leadTimeHours: 30,
          issues: [
            { repo: 'acme/app', number: 4, url: 'https://github.com/acme/app/issues/4', reopened: true },
            { repo: 'acme/<x>', number: 5, url: 'javascript:alert(1)', reopened: false },
          ],
        }),
      ]),
    );
    assert.ok(
      html.includes(
        '<td><a href="https://github.com/acme/app/issues/4" rel="noopener noreferrer">acme/app#4</a> <span class="tag warn">reopened</span>, acme/&lt;x&gt;#5</td>',
      ),
    );
    assert.ok(!html.includes('javascript:'));
    assert.ok(html.includes('<td class="n">30.0 h</td>'));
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
    assert.match(md, /\| 2026-W11 \| 2026-03-09 \| 0 \| — \| — \| — \|\n\| 2026-W10 /);
    assert.match(md, /Median lead time, issue opened to merged: \*\*30\.0 h\*\*/);
    assert.match(md, /Issue-closing PRs: \*\*2\*\*; no issue: \*\*1\*\*; closed issue later reopened: \*\*1\*\*/);
    assert.match(md, /\| Week \| Starts \| Merged \| Issue-closing \| Median PR time \| Median lead time \|/);
    assert.match(md, /\| 2026-W10 \| 2026-03-02 \| 3 \| 67% \| 5\.0 h \| 30\.0 h \|/);
    assert.match(md, /Left out: 1 excluded repo/);
    assert.match(md, /- By channel: archon 2 \(2 inferred\), local \(terminal or Quay\) 1 \(1 inferred\)/);
    assert.match(md, /- Archon match rate: \*\*60%\*\* \(3 of 5 completed implement runs matched to a merged PR\)/);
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
