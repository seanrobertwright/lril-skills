import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { noNotes } from './lib/notes.mjs';
import { esc, renderHtml, renderMarkdown, safeHref } from './lib/render.mjs';
import { wilson } from './lib/stats.mjs';
import { COMPLETION_BAR, REASONS, TIER_BARS, decideVerdict, frequencyMeasure, rateMeasure } from './lib/verdict.mjs';

describe('esc', () => {
  it('escapes HTML metacharacters', () => {
    assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
    assert.equal(esc(null), '');
    assert.equal(esc(3), '3');
  });
});

describe('safeHref', () => {
  it('allows http, https and mailto links', () => {
    assert.equal(safeHref('https://example.com/a'), 'https://example.com/a');
    assert.equal(safeHref('http://example.com/'), 'http://example.com/');
    assert.equal(safeHref('mailto:someone@example.com'), 'mailto:someone@example.com');
  });

  it('allows relative links', () => {
    assert.equal(safeHref('#data-notes'), '#data-notes');
    assert.equal(safeHref('reports/a.html'), 'reports/a.html');
    assert.equal(safeHref('../a.html?x=1'), '../a.html?x=1');
  });

  it('refuses every other scheme and junk', () => {
    const bad = [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<b>',
      'file:///etc/passwd',
      'vbscript:x',
      '//evil.example.com/x',
      '\\\\evil\\share',
      '',
      null,
      42,
    ];
    for (const url of bad) assert.equal(safeHref(url), null, String(url));
  });
});

/**
 * One feature in the report model's shape, built with the real measure and verdict functions.
 * `starts` and `finishes` null means no completion pair.
 */
function featureOf({
  id = 'f',
  tier = 'regular',
  eligible = 9,
  exposureDays = 27,
  adopters = 0,
  retained = 0,
  value = null,
  starts = null,
  finishes = null,
}) {
  const bars = TIER_BARS[tier];
  const measures = {
    adoption: { adopters, eligible, ...rateMeasure(adopters, eligible, bars.adoption) },
    retention: { retained, adopters, ...rateMeasure(retained, adopters, bars.retention) },
    frequency: { adopters, ...frequencyMeasure(value, bars.frequency) },
    completion:
      starts === null
        ? { finishes: null, starts: null, ...rateMeasure(0, 0, null) }
        : { finishes, starts, ...rateMeasure(Math.min(finishes, starts), starts, COMPLETION_BAR) },
  };
  return {
    id,
    description: `The ${id} feature`,
    added: '0.1.0',
    events: ['used'],
    tier,
    use: ['used'],
    eligible,
    exposureDays,
    measures,
    verdict: decideVerdict({ tier, eligible, exposureDays, measures }),
    notes: noNotes(),
  };
}

function modelOf(features, { weeks = 8, from = '2026-10-26', to = '2026-12-18', days = 54, zips = 0, retired = [], recordsOutside = 0 } = {}) {
  return {
    app: 'demo-app',
    generatedAt: '2026-12-18T14:03:22.418Z',
    window: { weeks, from, to, days, recordsOutside },
    period: { from: '2026-11-02T09:00:00.000Z', to: '2026-12-17T10:00:00.000Z' },
    inputs: {
      folder: 'inbox',
      files: 3,
      records: 412,
      zips,
      skippedLines: 0,
      newerSchema: { records: 0, versions: [], moreVersions: false },
      duplicates: 5,
      conflicts: { count: 0, examples: [] },
      unreadable: { count: 0, examples: [] },
      devExcluded: 2,
    },
    unknownEvents: [],
    notes: { file: null, found: false, error: null, app: noNotes(), unmatched: { count: 0, examples: [] }, setAside: { count: 0, examples: [] } },
    people: { active: 9, installs: 11 },
    features,
    retired,
    htmlPath: 'report.html',
  };
}

/** The `<tr>` of feature `id`. */
function rowOf(html, id) {
  const start = html.indexOf(`<span class="id">${id}</span>`);
  assert.ok(start >= 0, `row for ${id}`);
  return html.slice(html.lastIndexOf('<tr>', start), html.indexOf('</tr>', start));
}

/** The `<td>` cells of a row, in order. */
function cellsOf(row) {
  return row.split(/<td\b/).slice(1);
}

const pct = (x) => `${Math.round(x * 100)}%`;

describe('renderHtml: rate charts', () => {
  it('draws a dot, a translucent range and a bar tick, with an accessible label', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'search', adopters: 7, retained: 6, value: 2 })]));
    const [, adoption] = cellsOf(rowOf(html, 'search'));
    const { low, high } = wilson(7, 9);
    const label = `Adoption: 78% (7 of 9), 90% range ${pct(low)} to ${pct(high)}, bar 40%, clearly meets`;
    assert.match(adoption, /^ class="measure meets"/);
    assert.ok(adoption.includes(`<svg class="chart" role="img" aria-label="${label}"`), adoption);
    assert.match(adoption, /<circle class="dot" cx="[\d.]+" cy="[\d.]+" r="[\d.]+"/);
    assert.match(adoption, /<line class="range" x1="[\d.]+" x2="[\d.]+"/);
    assert.match(adoption, /<line class="tick" x1="[\d.]+" x2="[\d.]+"/);
    assert.match(html, /\.chart \.range \{[^}]*opacity/);
    assert.match(html, /\.chart \.tick \{[^}]*stroke: #000/);
  });

  it('places the dot, the range and the tick on a 0-100% scale', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'half', adopters: 2, eligible: 4, retained: 1, value: 1 })]));
    const adoption = cellsOf(rowOf(html, 'half'))[1];
    const num = (re) => Number(re.exec(adoption)[1]);
    const dot = num(/<circle class="dot" cx="([\d.]+)"/);
    const tick = num(/<line class="tick" x1="([\d.]+)"/);
    const low = num(/<line class="range" x1="([\d.]+)"/);
    const high = num(/<line class="range" x1="[\d.]+" x2="([\d.]+)"/);
    assert.ok(low < tick && tick < dot && dot < high, JSON.stringify({ low, tick, dot, high }));
  });

  it('colours each chart by its state', () => {
    const html = renderHtml(
      modelOf([featureOf({ id: 'mixed', adopters: 8, retained: 4, value: 3.5, tier: 'core' })]),
    );
    const [, adoption, retention] = cellsOf(rowOf(html, 'mixed'));
    assert.match(adoption, /^ class="measure borderline"/);
    assert.match(retention, /^ class="measure borderline"/);
    for (const state of ['meets', 'borderline', 'misses']) {
      assert.match(html, new RegExp(`\\.${state} \\.dot \\{[^}]*fill`));
    }
  });

  it('puts counts first under 20 eligible people, and the rate first from 20', () => {
    const small = renderHtml(modelOf([featureOf({ id: 'small', adopters: 7, retained: 6, value: 2 })]));
    assert.match(cellsOf(rowOf(small, 'small'))[1], /<span class="count">7 of 9 · 78%<\/span>/);
    const big = renderHtml(modelOf([featureOf({ id: 'big', eligible: 40, adopters: 30, retained: 20, value: 2 })]));
    assert.match(cellsOf(rowOf(big, 'big'))[1], /<span class="count">75% · 30 of 40<\/span>/);
  });

  it('shows the counted finishes, capped at starts, and says when more were recorded', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'cap', adopters: 7, retained: 6, value: 2, starts: 3, finishes: 5 })]));
    const completion = cellsOf(rowOf(html, 'cap'))[4];
    assert.match(completion, /3 of 3 · 100%/);
    assert.doesNotMatch(completion, /5 of 3/);
    assert.match(completion, /5 finishes recorded; counted as 3, the number of starts/);
  });
});

describe('renderHtml: cells that do not apply', () => {
  it('says "not judged" for occasional frequency and for no completion pair', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'rare', tier: 'occasional', adopters: 3, retained: 1, value: 1 })]));
    const [, , , frequency, completion] = cellsOf(rowOf(html, 'rare'));
    assert.match(frequency, /not judged/);
    assert.doesNotMatch(frequency, /<svg/);
    assert.match(completion, /<span class="empty">not judged<\/span>/);
    assert.doesNotMatch(completion, /<svg/);
  });

  it('says only "not judged" for occasional frequency when nobody used it, with no made-up value', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'unused', tier: 'occasional', adopters: 0 })]));
    const frequency = cellsOf(rowOf(html, 'unused'))[3];
    assert.equal(frequency, ' class="measure not-judged"><span class="empty">not judged</span></td>\n');
  });

  it('says "no adopters" for retention and frequency when nobody used it', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'none', adopters: 0 })]));
    const [, adoption, retention, frequency] = cellsOf(rowOf(html, 'none'));
    assert.match(adoption, /<svg/);
    assert.match(retention, /<span class="empty">no adopters<\/span>/);
    assert.match(frequency, /<span class="empty">no adopters<\/span>/);
  });
});

describe('renderHtml: frequency', () => {
  it('shows the median uses per week coloured by state, with its bar', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'often', adopters: 7, retained: 6, value: 2.5 })]));
    const frequency = cellsOf(rowOf(html, 'often'))[3];
    assert.match(frequency, /^ class="measure meets"/);
    assert.match(frequency, /<span class="value">2\.5<\/span> uses per active week/);
    assert.match(frequency, /bar 1 per week, clearly meets/);
  });
});

describe('renderHtml: header, legend and verdict', () => {
  it('states the app, window, people and installs, records and files, and the dev exclusion', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'a', adopters: 7, retained: 6, value: 2 })], { zips: 1 }));
    const header = html.slice(html.indexOf('<header>'), html.indexOf('</header>'));
    assert.match(header, /<h1>Feature tracking: demo-app<\/h1>/);
    assert.match(header, /Window: the 8 ISO weeks from 2026-10-26 to 2026-12-18/);
    assert.match(header, /9 people active on 11 installs/);
    assert.match(header, /412 distinct records kept from 3 run files, counting those inside 1 zip export/);
    assert.doesNotMatch(header, /records? read/);
    assert.match(header, /Dev builds are excluded/);
  });

  it('says records outside the window are left out, and that retired features count the earlier ones', () => {
    const live = featureOf({ id: 'a', adopters: 7, retained: 6, value: 2 });
    const old = { ...featureOf({ id: 'old', adopters: 7, retained: 6, value: 2 }), retired: '0.6.0' };
    const without = renderHtml(modelOf([live], { recordsOutside: 4 }));
    assert.match(without, /to 2026-12-18, 4 records outside it left out\. Records from/);
    const withRetired = renderHtml(modelOf([live], { recordsOutside: 4, retired: [old] }));
    assert.match(withRetired, /4 records outside it left out, except that the Retired list also counts those before it\./);
  });

  it('states the people rule the model uses: one install, one person, under its label once it has one', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'a', adopters: 7, retained: 6, value: 2 })]));
    assert.match(html, /once any record from an install carries a user label, all of that install's records count under a label/);
  });

  it('carries a legend for the dot, the range, the tick and the three state colours', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'a', adopters: 7, retained: 6, value: 2 })]));
    const legend = html.slice(html.indexOf('<ul class="legend"'), html.indexOf('</ul>', html.indexOf('<ul class="legend"')));
    assert.match(legend, /aria-label="How to read the charts"/);
    assert.match(legend, /Dot: the value/);
    assert.match(legend, /Translucent bar: the 90% range/);
    assert.match(legend, /Black tick: the bar the measure is judged against</);
    assert.doesNotMatch(legend, /tier/);
    assert.match(legend, /<li class="meets">[\s\S]*Clearly meets/);
    assert.match(legend, /<li class="borderline">[\s\S]*Borderline/);
    assert.match(legend, /<li class="misses">[\s\S]*Clearly misses/);
  });

  it('names the borderline measures only under a leaning verdict', () => {
    // 2 of 9 adopters, never again, rarely: a firm improve (frequency clearly misses) whose
    // adoption miss is borderline.
    const firm = featureOf({ id: 'firm', adopters: 2, retained: 0, value: 0.2 });
    assert.equal(firm.verdict.leaning, false);
    assert.ok(firm.verdict.borderline.length > 0);
    const leaning = featureOf({ id: 'leaning', adopters: 8, retained: 4, value: 3.5, tier: 'core' });
    assert.equal(leaning.verdict.leaning, true);
    const html = renderHtml(modelOf([firm, leaning]));
    assert.doesNotMatch(rowOf(html, 'firm'), /Borderline/);
    assert.match(rowOf(html, 'leaning'), /Leaning because borderline: retention/);
  });

  it('warns in the page and the summary when the window is too short for any verdict', () => {
    const short = modelOf([featureOf({ id: 'a', adopters: 7, retained: 6, value: 2 })], {
      weeks: 1,
      from: '2026-12-14',
      to: '2026-12-18',
      days: 5,
    });
    const warning = /too short for any verdict: it spans 5 days, and a feature needs at least 14 days of exposure/;
    assert.match(renderHtml(short), warning);
    assert.match(renderMarkdown(short, 'report.html'), warning);
    const long = modelOf([featureOf({ id: 'a', adopters: 7, retained: 6, value: 2 })]);
    assert.doesNotMatch(renderHtml(long), /too short/);
    assert.doesNotMatch(renderMarkdown(long, 'report.html'), /too short/);
  });

  it('says the summary counts are distinct records kept', () => {
    const summary = renderMarkdown(modelOf([featureOf({ id: 'a', adopters: 7, retained: 6, value: 2 })]), 'report.html');
    assert.match(summary, /412 distinct records kept from 3 run files/);
  });
});

describe('renderHtml: data notes', () => {
  it('explains why counts come first below 20 eligible people', () => {
    const html = renderHtml(modelOf([featureOf({ id: 'a', adopters: 7, retained: 6, value: 2 })]));
    const notes = html.slice(html.indexOf('<h2 id="data-notes">'));
    assert.match(notes, /Counts come first \(&quot;7 of 9 · 78%&quot;\) for a feature with fewer than 20 eligible people/);
  });
});

describe('renderHtml: retired features', () => {
  it('lists them after the matrix and before the data notes, escaped, with completion capped at starts', () => {
    const old = { ...featureOf({ id: 'old<b>', adopters: 7, retained: 6, value: 2, starts: 3, finishes: 5 }), retired: '0.6.0' };
    const html = renderHtml(modelOf([featureOf({ id: 'a', adopters: 7, retained: 6, value: 2 })], { retired: [old] }));
    const table = html.indexOf('</table>');
    const retired = html.indexOf('<h2 id="retired">Retired</h2>');
    const notes = html.indexOf('<h2 id="data-notes">');
    assert.ok(table < retired && retired < notes, JSON.stringify({ table, retired, notes }));
    const section = html.slice(retired, notes);
    assert.match(section, /<ul class="retired">/);
    assert.match(section, /old&lt;b&gt;/);
    assert.doesNotMatch(section, /old<b>/);
    assert.match(section, /Completion: 3 of 3 \(100%\)\. 5 finishes recorded; counted as 3, the number of starts\./);
    assert.doesNotMatch(section, /5 of 3/);
  });
});

describe('verdict wording', () => {
  it('words keep as "at or above", since "meets" means the whole range is', () => {
    assert.equal(REASONS.keep, 'Every judged measure is at or above its bar.');
  });

  it('uses "an" before a vowel tier', () => {
    assert.equal(REASONS.lessOften('occasional'), 'Used less often than an occasional feature should be.');
    assert.equal(REASONS.lessOften('core'), 'Used less often than a core feature should be.');
  });
});
