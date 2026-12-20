import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { MAX_TEXT, parseNotes } from './lib/notes.mjs';
import {
  SKIP_WITHOUT_STRIPPING,
  inboxFor,
  record,
  runAnalyse,
  splitJsonOutput,
  withTempDir,
  writeRunFile,
} from './test-support.mjs';

const APP = 'demo-app';
// Four ISO weeks ending Monday 2026-11-30: the window runs from 2026-11-09 to 2026-11-30.
const WINDOW = ['--window', '4', '--until', '2026-11-30'];
const WEEKS = ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'];

const PLAN = `export const plan = {
  app: { description: 'The app', added: '0.1.0', events: { launched: {} } },
  calm: { description: 'Calm mode', added: '0.1.0', formerly: ['focus'], events: { entered: {} } },
  export: { description: 'Export', added: '0.1.0', events: { started: {} } },
  legacy: { description: 'Old thing', added: '0.1.0', retired: '0.4.0', events: { used: {} } },
} as const;\n`;

function ts(day, hour = 10) {
  return `${day}T${String(hour).padStart(2, '0')}:00:00.000Z`;
}

function records() {
  const recs = [];
  for (const p of ['p1', 'p2', 'p3']) {
    for (const day of WEEKS) recs.push(record({ install: p, ts: ts(day, 9), name: 'app.launched' }));
  }
  recs.push(record({ install: 'p1', ts: ts(WEEKS[0], 11), name: 'calm.entered' }));
  recs.push(record({ install: 'p2', ts: ts(WEEKS[1], 11), name: 'export.started' }));
  return recs;
}

const PLAN_WITHOUT_APP = `export const plan = {
  export: { description: 'Export', added: '0.1.0', events: { started: {} } },
} as const;\n`;

/**
 * Run analyse with `--json`; `notes` is the notes.md text, or undefined for no file. Returns the
 * model, the HTML and how long the run took.
 */
function analyse(notes, planSource = PLAN) {
  return withTempDir((home) => {
    writeRunFile(inboxFor(home, APP), 'events.jsonl', records());
    if (notes !== undefined) fs.writeFileSync(path.join(home, APP, 'notes.md'), notes);
    const plan = path.join(home, 'plan.ts');
    fs.writeFileSync(plan, planSource);
    const started = performance.now();
    const result = runAnalyse([APP, '--plan', plan, '--json', ...WINDOW], { home });
    const ms = performance.now() - started;
    assert.equal(result.status, 0, result.stderr);
    const { model } = splitJsonOutput(result.stdout);
    return { model, ms, html: fs.readFileSync(model.htmlPath, 'utf8') };
  });
}

function feature(model, id) {
  const found = [...model.features, ...model.retired].find((f) => f.id === id);
  assert.ok(found, `feature ${id} in the model`);
  return found;
}

describe('analyse: qualitative notes', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('shows each heading\'s bullets under its own feature', () => {
    const { model, html } = analyse(`# Notes

## export
- 2026-11-20, Priya: never found the export button
- 2026-11-25: exported twice by mistake

## app
- 2026-11-12, Sam: starts slowly
`);
    assert.deepEqual(feature(model, 'export').notes, {
      inWindow: 2,
      shown: [
        { date: '2026-11-25', text: 'exported twice by mistake' },
        { date: '2026-11-20', text: 'Priya: never found the export button' },
      ],
      earlier: 0,
      later: 0,
    });
    assert.deepEqual(feature(model, 'app').notes.shown, [{ date: '2026-11-12', text: 'Sam: starts slowly' }]);
    assert.deepEqual(feature(model, 'calm').notes, { inWindow: 0, shown: [], earlier: 0, later: 0 });
    assert.deepEqual(model.notes.app, { inWindow: 0, shown: [], earlier: 0, later: 0 });
    assert.deepEqual(model.notes.unmatched, { count: 0, examples: [] });
    assert.deepEqual(model.notes.setAside, { count: 0, examples: [] });
    assert.doesNotMatch(html, /aria-label="App notes"/);

    const exportRow = html.slice(html.indexOf('<span class="id">export</span>'));
    const row = exportRow.slice(0, exportRow.indexOf('</tr>'));
    assert.match(row, /<details class="notes"><summary>Notes \(2\)<\/summary>/);
    assert.match(row, /<li><span class="note-date">2026-11-25<\/span> exported twice by mistake<\/li>\n<li><span class="note-date">2026-11-20<\/span> Priya: never found the export button<\/li>/);
  });

  it('shows only bullets dated inside the window and counts older ones', () => {
    const { model, html } = analyse(`## export
- 2026-11-09, first day of the window
- 2026-11-08, the day before it
- 2026-06-01, long ago
- 2026-11-30, last day of the window
- 2026-12-01, after the window
`);
    const notes = feature(model, 'export').notes;
    assert.deepEqual(notes.shown.map((n) => n.date), ['2026-11-30', '2026-11-09']);
    assert.equal(notes.earlier, 2);
    assert.equal(notes.later, 1);
    assert.match(html, /Notes \(2, 2 earlier, 1 later\)/);
    assert.doesNotMatch(html, /long ago/);
  });

  it('counts a feature with only earlier notes without listing them', () => {
    const { html } = analyse('## export\n- 2026-01-01, old\n');
    assert.match(html, /<p class="notes">Notes \(0, 1 earlier\)<\/p>/);
    assert.doesNotMatch(html, />old</);
  });

  it('matches a heading for a renamed feature through formerly', () => {
    const { model } = analyse('## focus\n- 2026-11-20, liked the quiet\n\n## calm\n- 2026-11-21, more\n');
    assert.deepEqual(feature(model, 'calm').notes.shown.map((n) => n.text), ['more', 'liked the quiet']);
    assert.deepEqual(model.notes.unmatched, { count: 0, examples: [] });
  });

  it('attaches notes to a retired feature', () => {
    const { model, html } = analyse('## legacy\n- 2026-11-20, miss it\n');
    assert.deepEqual(feature(model, 'legacy').notes.shown, [{ date: '2026-11-20', text: 'miss it' }]);
    assert.match(html.slice(html.indexOf('id="retired"')), /Notes \(1\)/);
  });

  it('shows a retired feature\'s notes from before the window, as its numbers count those records', () => {
    const { model } = analyse('## legacy\n- 2025-01-05, liked it then\n- 2026-11-20, miss it\n- 2026-12-20, after the window\n## export\n- 2025-01-05, old\n');
    assert.deepEqual(feature(model, 'legacy').notes, {
      inWindow: 2,
      shown: [
        { date: '2026-11-20', text: 'miss it' },
        { date: '2025-01-05', text: 'liked it then' },
      ],
      earlier: 0,
      later: 1,
    });
    assert.deepEqual(feature(model, 'export').notes, { inWindow: 0, shown: [], earlier: 1, later: 0 });
  });

  it('lists a heading that matches no feature in the data notes', () => {
    const { model, html } = analyse('## exprot\n- 2026-11-20, typo heading\n- 2026-11-21, again\n');
    assert.deepEqual(model.notes.unmatched, { count: 1, examples: [{ heading: 'exprot', bullets: 2 }] });
    const dataNotes = html.slice(html.indexOf('id="data-notes"'));
    assert.match(dataNotes, /Notes headings that match no feature[^<]*\n<ul>\n<li><span class="id">exprot<\/span>: 2 bullets<\/li>/);
    assert.doesNotMatch(html, /typo heading/);
  });

  it('reports bullets with a malformed or missing date in the data notes', () => {
    const { model, html } = analyse(`- 2026-11-20, before any heading
## export
- 2026-13-01, month thirteen
- Priya said hello
- 2026-11-20, fine
`);
    assert.deepEqual(model.notes.setAside, {
      count: 3,
      examples: [
        { line: 1, heading: null, text: '- 2026-11-20, before any heading', reason: 'not under a ## feature heading' },
        { line: 3, heading: 'export', text: '- 2026-13-01, month thirteen', reason: 'does not start with a YYYY-MM-DD date' },
        { line: 4, heading: 'export', text: '- Priya said hello', reason: 'does not start with a YYYY-MM-DD date' },
      ],
    });
    assert.equal(feature(model, 'export').notes.shown.length, 1);
    const dataNotes = html.slice(html.indexOf('id="data-notes"'));
    assert.match(dataNotes, /Notes lines set aside: 3/);
    assert.match(dataNotes, /line 3 \(export\): does not start with a YYYY-MM-DD date: <span class="id">- 2026-13-01, month thirteen<\/span>/);
  });

  it('handles a missing notes.md silently', () => {
    const { model, html } = analyse(undefined);
    assert.equal(model.notes.found, false);
    assert.deepEqual(model.notes.unmatched, { count: 0, examples: [] });
    assert.deepEqual(model.notes.setAside, { count: 0, examples: [] });
    assert.deepEqual(feature(model, 'export').notes, { inWindow: 0, shown: [], earlier: 0, later: 0 });
    assert.doesNotMatch(html, /class="notes"/);
    assert.doesNotMatch(html, /Notes headings|Notes lines/);
  });

  it('never changes a verdict', () => {
    const without = analyse(undefined).model;
    const withNotes = analyse(`## export
- 2026-11-20, best feature ever, keep it
- 2026-11-21, love it
## calm
- 2026-11-20, useless, cut it
`).model;
    const verdicts = (model) => model.features.map((f) => [f.id, f.verdict]);
    assert.deepEqual(verdicts(withNotes), verdicts(without));
    assert.deepEqual(
      withNotes.features.map((f) => f.measures),
      without.features.map((f) => f.measures),
    );
  });

  it('escapes hostile note text and headings', () => {
    const { html } = analyse(`## export
- 2026-11-20, <script>alert(1)</script> & "quotes" 'single' <img src=x onerror=alert(2)>
## <b>bad</b>
- 2026-11-20, x
## export
- <i>no date</i>
`);
    assert.doesNotMatch(html, /<script>|<img|<b>bad|<i>no/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;quotes&quot; &#39;single&#39; &lt;img src=x onerror=alert\(2\)&gt;/);
    assert.match(html, /&lt;b&gt;bad&lt;\/b&gt;/);
    assert.match(html, /&lt;i&gt;no date&lt;\/i&gt;/);
  });

  it('reads CRLF line endings, a byte order mark and continuation lines', () => {
    const { model } = analyse('\uFEFF## export\r\n- 2026-11-20, first line\r\n  and its second line\r\n* 2026-11-21 star bullet\r\n');
    assert.deepEqual(feature(model, 'export').notes.shown, [
      { date: '2026-11-21', text: 'star bullet' },
      { date: '2026-11-20', text: 'first line and its second line' },
    ]);
  });

  it('shows ## app notes in an app-level block when the plan declares no app feature', () => {
    const { model, html } = analyse(
      '## app\n- 2026-11-20, <b>slow</b> to start\n- 2026-01-01, old\n## export\n- 2026-11-21, fine\n',
      PLAN_WITHOUT_APP,
    );
    assert.deepEqual(model.notes.app, {
      inWindow: 1,
      shown: [{ date: '2026-11-20', text: '<b>slow</b> to start' }],
      earlier: 1,
      later: 0,
    });
    assert.deepEqual(model.notes.unmatched, { count: 0, examples: [] });
    const block = html.slice(html.indexOf('aria-label="App notes"'), html.indexOf('<h2>Features</h2>'));
    assert.match(block, /<summary>Notes \(1, 1 earlier\)<\/summary>/);
    assert.match(block, /&lt;b&gt;slow&lt;\/b&gt; to start/);
    assert.ok(html.indexOf('aria-label="App notes"') < html.indexOf('<table>'));
    assert.doesNotMatch(html.slice(html.indexOf('id="data-notes"')), /Notes headings/);
  });

  it('lists at most 50 notes per feature and cuts long note text', () => {
    const bullets = [];
    for (let i = 0; i < 60; i += 1) bullets.push(`- 2026-11-${String(10 + (i % 20)).padStart(2, '0')}, note ${i}`);
    bullets.push(`- 2026-11-30, ${'x'.repeat(5000)}`);
    const { model, html } = analyse(`## export\n${bullets.join('\n')}\n`);
    const notes = feature(model, 'export').notes;
    assert.equal(notes.inWindow, 61);
    assert.equal(notes.shown.length, 50);
    assert.equal(notes.shown[0].text.length, 1000);
    assert.ok(notes.shown[0].text.endsWith('…'));
    assert.match(html, /<summary>Notes \(61\)<\/summary>/);
    assert.match(html, /<li>and 11 more<\/li>/);
  });

  it('counts many distinct unmatched headings quickly and lists 50', () => {
    const lines = [];
    for (let i = 0; i < 100_000; i += 1) lines.push(`## typo-${i}`, `- 2026-11-20, x`);
    const { model, html, ms } = analyse(`${lines.join('\n')}\n`);
    assert.equal(model.notes.unmatched.count, 100_000);
    assert.equal(model.notes.unmatched.examples.length, 50);
    assert.deepEqual(model.notes.unmatched.examples[0], { heading: 'typo-0', bullets: 1 });
    assert.match(html, /<li>and 99950 more<\/li>/);
    assert.ok(ms < 15_000, `took ${ms} ms`);
  });

  it('reports a heading with no space, an orphan indented bullet and caps set-aside lines', () => {
    const many = Array.from({ length: 60 }, () => '- undated').join('\n');
    const { model, html } = analyse(`## export
- 2026-11-20, kept
##calm
- 2026-11-21, after a broken heading

  - 2026-11-22, orphan
+ 2026-11-23, plus bullet
## export
+ 2026-11-24, plus bullet
- ${'y'.repeat(3000)}
${many}
`);
    assert.deepEqual(feature(model, 'export').notes.shown.map((n) => n.text), ['plus bullet', 'kept']);
    assert.deepEqual(feature(model, 'calm').notes.inWindow, 0);
    const [heading, orphanBullet, orphan, plus, long] = model.notes.setAside.examples;
    assert.deepEqual(heading, {
      line: 3,
      heading: null,
      text: '##calm',
      reason: 'a heading needs a space after its #s; the bullets after it are set aside too',
    });
    assert.deepEqual(orphanBullet, { line: 4, heading: null, text: '- 2026-11-21, after a broken heading', reason: 'not under a ## feature heading' });
    assert.deepEqual(orphan, { line: 6, heading: null, text: '- 2026-11-22, orphan', reason: 'an indented bullet with no dated bullet above it' });
    assert.equal(plus.line, 7);
    assert.equal(long.text.length, 1000);
    assert.equal(model.notes.setAside.count, 65);
    assert.equal(model.notes.setAside.examples.length, 50);
    assert.match(html, /Notes lines set aside: 65\n<ul>/);
    assert.match(html, /<li>and 15 more<\/li>/);
  });

  it('reports a notes path it cannot read without failing the run', () => {
    withTempDir((home) => {
      writeRunFile(inboxFor(home, APP), 'events.jsonl', records());
      fs.mkdirSync(path.join(home, APP, 'notes.md'));
      const plan = path.join(home, 'plan.ts');
      fs.writeFileSync(plan, PLAN);
      const result = runAnalyse([APP, '--plan', plan, '--json', ...WINDOW], { home });
      assert.equal(result.status, 0, result.stderr);
      const { model } = splitJsonOutput(result.stdout);
      assert.equal(model.notes.found, true);
      assert.match(model.notes.error, /could not be read/);
      assert.match(fs.readFileSync(model.htmlPath, 'utf8'), /notes\.md could not be read/);
    });
  });
});

describe('notes: set-aside lines', () => {
  it('clips the heading a set-aside line sits under to one line', () => {
    const { setAside } = parseNotes(`## ${'h'.repeat(5000)}\n- undated\n- also undated\n`);
    assert.equal(setAside.count, 2);
    for (const example of setAside.examples) {
      assert.equal(example.heading.length, MAX_TEXT);
      assert.ok(example.heading.endsWith('…'));
    }
  });
});
