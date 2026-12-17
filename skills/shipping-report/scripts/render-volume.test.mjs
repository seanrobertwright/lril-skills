import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { renderHtml, renderMarkdown, TABLE_LIMIT } from './lib/render.mjs';

const noChannels = { factory: 0, archon: 0, cloud: 0, quay: 0, terminal: 0, local: 0 };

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
    channel: 'local',
    inferredFrom: 'no signal',
    confidence: 'inferred',
    issues: [],
    noIssue: true,
    reopened: false,
    leadTimeHours: null,
    volume: null,
    ...extra,
  };
}

function push(n, extra) {
  return {
    id: `acme/app@sha${n}`,
    repo: 'acme/app',
    sha: `sha${n}`,
    url: `https://github.com/acme/app/commit/sha${n}`,
    title: `chore: push ${n}`,
    committedAt: '2026-03-04T10:00:00Z',
    date: '2026-03-04',
    ...extra,
  };
}

function pushBucket(recent, extra = {}) {
  return {
    total: recent.length,
    weeks: [
      { week: '2026-W10', start: '2026-03-02', pushes: recent.length },
      { week: '2026-W11', start: '2026-03-09', pushes: 0 },
    ],
    repos: recent.length ? [{ repo: 'acme/app', pushes: recent.length }] : [],
    recent,
    dropped: { 'excluded repo': 0, 'pull request merge': 0, 'bad timestamp': 0, 'outside range': 0 },
    ...extra,
  };
}

function model(prs = [], extra = {}) {
  return {
    range: { from: '2026-03-02', to: '2026-03-15', timeZone: 'UTC' },
    totals: { mergedPrs: prs.length, medianPrTimeHours: 5, byChannel: { ...noChannels, local: prs.length }, weeks: 2, dropped: {} },
    weeks: [
      { week: '2026-W10', start: '2026-03-02', merged: prs.length, medianPrTimeHours: 5, byChannel: { ...noChannels, local: prs.length } },
      { week: '2026-W11', start: '2026-03-09', merged: 0, medianPrTimeHours: null, byChannel: { ...noChannels } },
    ],
    archon: { available: true, problem: null, matchRate: { repos: [], total: { completedRuns: 0, matchedRuns: 0, rate: null } } },
    prs,
    lineCounts: { exclude: ['*.lock', 'gen/<x>/**'], measuredPrs: prs.filter((p) => p.volume).length },
    pushes: pushBucket([]),
    ...extra,
  };
}

describe('volume on the dashboard', () => {
  it('shows commits, lines added and deleted, and files changed per PR, with a dash when unknown', () => {
    const html = renderHtml(
      model([
        prRow({ volume: { commits: 3, additions: 1234, deletions: 56, files: 7, excludedFiles: 2 } }),
        prRow({ id: 'acme/app#2', number: 2 }),
      ]),
    );
    assert.match(html, /<th scope="col">Commits<\/th><th scope="col">Lines added<\/th><th scope="col">Lines deleted<\/th><th scope="col">Files changed<\/th>/);
    assert.ok(html.includes('<td class="n">3</td><td class="n">+1,234</td><td class="n">−56</td><td class="n">7</td>'));
    assert.ok(html.includes('<td class="n">—</td><td class="n">—</td><td class="n">—</td><td class="n">—</td>'));
  });

  it('names the globs left out of line counts, escaped', () => {
    const html = renderHtml(model([prRow({ volume: { commits: 1, additions: 1, deletions: 0, files: 1, excludedFiles: 0 } })]));
    assert.ok(html.includes('<code>*.lock</code>, <code>gen/&lt;x&gt;/**</code>'));
    assert.ok(html.includes('1 of 1 PRs'));
  });
});

describe('unreviewed shipping on the dashboard', () => {
  it('lists direct pushes in their own section, escaped, linking only safe URLs', () => {
    const html = renderHtml(
      model([], {
        pushes: pushBucket([
          push(1, { title: '<b>hot</b> fix' }),
          push(2, { repo: 'acme/<tool>', url: 'javascript:alert(1)', title: 'Sneaky' }),
        ]),
      }),
    );
    assert.ok(html.includes('<h2>Unreviewed shipping</h2>'));
    assert.ok(html.includes('<a href="https://github.com/acme/app/commit/sha1" rel="noopener noreferrer">&lt;b&gt;hot&lt;/b&gt; fix</a>'));
    assert.ok(html.includes('<td>Sneaky</td>'));
    assert.ok(html.includes('<td>acme/&lt;tool&gt;</td>'));
    assert.ok(!html.includes('javascript:'));
    assert.ok(html.includes('aria-label="Direct pushes per week"'));
    assert.ok(html.includes('<title>Week of 2026-03-02 (2026-W10): 2 direct pushes</title>'));
    assert.match(html, /<tr><td>acme\/app<\/td><td class="n">2<\/td><\/tr>/);
    assert.match(html, /not counted in any PR number/);
  });

  it('says so when there were no direct pushes', () => {
    const html = renderHtml(model());
    assert.ok(html.includes('<h2>Unreviewed shipping</h2>'));
    assert.ok(html.includes('No direct pushes to a default branch in this range.'));
  });

  it('caps the push list', () => {
    const recent = Array.from({ length: TABLE_LIMIT + 3 }, (_, i) => push(i));
    const html = renderHtml(model([], { pushes: pushBucket(recent) }));
    assert.equal(html.match(/<tr><td>2026-03-04<\/td>/g).length, TABLE_LIMIT);
    assert.ok(html.includes(`The ${TABLE_LIMIT} most recent of ${TABLE_LIMIT + 3}.`));
  });

  it('refuses a malformed push bucket', () => {
    assert.throws(() => renderHtml(model([], { pushes: { total: 'many' } })), /pushes/);
  });

  it('gives the direct-push count in the chat summary, apart from the PR numbers', () => {
    const md = renderMarkdown(model([], { pushes: pushBucket([push(1), push(2)]) }));
    assert.match(md, /- Unreviewed shipping \(direct pushes to a default branch, in no PR number\): \*\*2\*\* commits in 1 repo/);
  });
});
