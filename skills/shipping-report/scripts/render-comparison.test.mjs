import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { analyze } from './lib/analyze.mjs';
import { renderHtml } from './lib/render.mjs';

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

/** A model with PRs, quality detail, sessions and Archon runs, so every chart on the page is drawn. */
function fullModel(extra = {}) {
  return analyze({
    config,
    todayDate: '2026-10-25',
    prs: [pr('2026-09-29T10:00:00Z'), pr('2026-10-14T10:00:00Z', { quality: { files: ['a.js'], reviews: [], failedChecks: [] } })],
    events: [ARCHON, FACTORY],
    sessions: [{ cwd: 'E:/app', timestamps: ['2026-10-13T09:00:00Z', '2026-10-13T09:20:00Z'] }],
    archonRuns: [],
    ...extra,
  });
}

/** Every chart's SVG on the page. */
function charts(html) {
  return html.match(/<svg class="chart"[\s\S]*?<\/svg>/g) ?? [];
}

describe('renderHtml: event markers', () => {
  it('draws each dated event as a marker on every chart', () => {
    const html = renderHtml(fullModel());
    const all = charts(html);
    assert.ok(all.length >= 4, `expected the page's charts, found ${all.length}`);
    for (const svg of all) {
      assert.match(svg, /<g class="event">.*<title>Archon adopted \(2026-10-09\)<\/title>/s, svg.slice(0, 120));
    }
  });

  it('shows the undated factory entry nowhere, and on every chart once it has a date', () => {
    const undated = renderHtml(fullModel());
    assert.ok(!undated.includes('Software Factory adopted'));
    const dated = renderHtml(fullModel({ events: [ARCHON, { ...FACTORY, date: '2026-10-20' }] }));
    for (const svg of charts(dated)) assert.match(svg, /<title>Software Factory adopted \(2026-10-20\)<\/title>/);
  });

  it('escapes event names', () => {
    const html = renderHtml(fullModel({ events: [{ name: '<script>x</script>', date: '2026-10-09', channel: null }] }));
    assert.ok(!html.includes('<script>x'));
    assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'));
  });
});
