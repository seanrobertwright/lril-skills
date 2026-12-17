import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { analyze } from './lib/analyze.mjs';
import { renderHtml, renderMarkdown } from './lib/render.mjs';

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

/** The part of the page from an h2 heading to the next h2. */
function section(html, heading) {
  const start = html.indexOf(`<h2>${heading}</h2>`);
  assert.notEqual(start, -1, `the dashboard has a "${heading}" section`);
  const end = html.indexOf('<h2>', start + 1);
  return html.slice(start, end === -1 ? undefined : end);
}

const stampedVia = (channel) => ({ commits: [{ trailers: [{ key: 'Shipped-Via', value: channel }] }] });

describe('renderHtml: Software Factory', () => {
  it('shows the "no runs yet" placeholder while nothing matches', () => {
    const html = renderHtml(fullModel());
    const factory = section(html, 'Software Factory');
    assert.match(factory, /Software Factory: no runs yet/);
    assert.match(factory, /no factory matcher is set/i);
  });

  it('says the matcher is set but has matched nothing', () => {
    const html = renderHtml(fullModel({ config: { ...config, factory: { workflows: ['*:factory-*'] } } }));
    const factory = section(html, 'Software Factory');
    assert.match(factory, /Software Factory: no runs yet/);
    assert.doesNotMatch(factory, /no factory matcher is set/i);
  });

  it('shows data once a run matches', () => {
    const html = renderHtml(
      fullModel({
        config: { ...config, factory: { packs: ['octo.factory'] } },
        prs: [pr('2026-10-14T10:00:00Z', { closingIssues: [{ repo: 'acme/app', number: 9, createdAt: '2026-10-13T00:00:00Z' }] })],
        archonRuns: [
          { id: 'f1', repo: 'acme/app', workflow: 'octo/x:build', pack: 'octo.factory', status: 'completed', ticket: 9, startedAt: '2026-10-13T08:00:00Z', tokens: { input: 900, output: 100 } },
        ],
      }),
    );
    const factory = section(html, 'Software Factory');
    assert.doesNotMatch(factory, /no runs yet/);
    assert.match(factory, /1 factory run/);
    assert.match(factory, /1 merged PR \(1 inferred\)/);
  });
});

describe('renderHtml: limitations', () => {
  it('states each limitation, with the inferred share and the Archon match rate', () => {
    const model = fullModel({
      prs: [pr('2026-09-29T10:00:00Z'), pr('2026-10-14T10:00:00Z', { ...stampedVia('archon') }), pr('2026-10-15T10:00:00Z', { headRef: 'feat/issue-4' })],
      archonRuns: [
        { id: 'a', repo: 'acme/app', workflow: 'x:implement', status: 'completed', ticket: 4, startedAt: '2026-10-14T08:00:00Z' },
        { id: 'b', repo: 'acme/app', workflow: 'x:implement', status: 'completed', ticket: 99, startedAt: '2026-10-14T08:00:00Z' },
      ],
    });
    const limits = section(renderHtml(model), 'Limitations');
    assert.match(limits, /2 of 3 merged PRs have an inferred channel/);
    assert.match(limits, /Quay.*cannot be told apart from plain-terminal work/s);
    assert.match(limits, /Archon history starts 2026-10-09/);
    assert.match(limits, /Archon match rate: 50% \(1 of 2 completed implement runs matched to a merged PR\)/);
  });

  it('says when Archon could not be read', () => {
    const model = fullModel({ archonProblem: 'the archon command is not installed' });
    const limits = section(renderHtml(model), 'Limitations');
    assert.match(limits, /Archon runs could not be read \(the archon command is not installed\)/);
  });
});

describe('renderHtml: same-period comparison', () => {
  it('compares the channels over the weeks since Archon was adopted', () => {
    const model = fullModel({
      prs: [pr('2026-09-29T10:00:00Z'), pr('2026-10-13T10:00:00Z', stampedVia('archon')), pr('2026-10-14T10:00:00Z'), pr('2026-10-20T10:00:00Z')],
    });
    const view = section(renderHtml(model), 'Did Archon help?');
    assert.match(view, /2 weeks from 2026-10-12 to 2026-10-25/);
    assert.match(view, /only the whole weeks that start on or after 2026-10-09/);
    assert.match(view, /<td>archon<\/td><td class="n">1 \(1 stamped\)<\/td><td class="n">0\.5<\/td>/);
    assert.match(view, /<td>local \(terminal or Quay\)<\/td><td class="n">2 \(2 inferred\)<\/td><td class="n">1\.0<\/td>/);
    assert.match(view, /<th scope="col">Closed issue reopened<\/th>/);
    assert.match(view, /<th scope="col">Human touch-ups per PR<\/th>/);
  });

  it('says so when no whole week has passed since Archon was adopted', () => {
    const model = analyze({ config, todayDate: '2026-10-10', prs: [], events: [ARCHON] });
    const view = section(renderHtml(model), 'Did Archon help?');
    assert.match(view, /No whole week since 2026-10-09 yet/);
  });
});

describe('renderHtml: weekly series', () => {
  it('charts lead time, each quality rate and leverage per week', () => {
    const html = renderHtml(fullModel());
    const labels = charts(html).map((svg) => /aria-label="([^"]*)"/.exec(svg)[1]);
    for (const label of [
      'Median lead time per week, in hours',
      'Reverted per week',
      'Followed up per week',
      'Closed issue reopened per week',
      'Review rounds per PR per week',
      'Failed CI runs per PR per week',
      'Human touch-ups per PR per week',
      'Merged PRs per hands-on hour per week',
      'Tokens per merged archon PR per week',
    ]) {
      assert.ok(labels.includes(label), `a chart labelled "${label}" (found: ${labels.join('; ')})`);
    }
  });
});

describe('renderHtml: weekly factory tokens', () => {
  it('charts tokens per merged factory PR only once a factory run matches', () => {
    const run = { id: 'f1', repo: 'acme/app', workflow: 'octo/sf:factory-build', status: 'completed', ticket: 5, startedAt: '2026-10-13T08:00:00Z', tokens: { input: 900, output: 100 } };
    const closes5 = () => pr('2026-10-13T10:00:00Z', { closingIssues: [{ repo: 'acme/app', number: 5, createdAt: '2026-10-12T00:00:00Z' }] });
    const label = 'Tokens per merged factory PR per week';
    const without = renderHtml(fullModel({ prs: [closes5()], archonRuns: [run] }));
    assert.ok(!without.includes(label));
    const factoryConfig = { ...config, factory: { workflows: ['*:factory-*'] } };
    const html = renderHtml(fullModel({ config: factoryConfig, prs: [closes5()], archonRuns: [run] }));
    const svg = charts(html).find((c) => c.includes(`aria-label="${label}"`));
    assert.ok(svg, 'a factory token chart');
    assert.match(svg, /1\.0k factory tokens, 1\.0k per merged factory PR/);
  });
});

describe('renderMarkdown: comparison and factory', () => {
  it('gives each channel’s merged PRs a week over the comparison weeks, and the factory state', () => {
    const model = fullModel({
      prs: [pr('2026-09-29T10:00:00Z'), pr('2026-10-13T10:00:00Z', stampedVia('archon')), pr('2026-10-14T10:00:00Z'), pr('2026-10-20T10:00:00Z')],
    });
    const summary = renderMarkdown(model);
    assert.match(summary, /^- Since Archon, same 2 weeks from 2026-10-12: merged PRs a week by channel: archon 0\.5, local \(terminal or Quay\) 1\.0$/m);
    assert.match(summary, /^- Software Factory: no runs yet$/m);
  });

  it('gives the same factory state in the dashboard and in chat when runs could not be read', () => {
    const model = { ...fullModel(), factory: { configured: true, runs: null, mergedPrs: 2, stampedPrs: 2 } };
    assert.match(section(renderHtml(model), 'Software Factory'), /Archon runs could not be read; 2 merged PRs \(2 stamped\)/);
    assert.match(renderMarkdown(model), /^- Software Factory: runs not read, 2 merged PRs$/m);
  });
});
