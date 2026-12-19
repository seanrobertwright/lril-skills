import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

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

/** Run analyse with `--json`; `notes` is the notes.md text, or undefined for no file. */
function analyse(notes) {
  return withTempDir((home) => {
    writeRunFile(inboxFor(home, APP), 'events.jsonl', records());
    if (notes !== undefined) fs.writeFileSync(path.join(home, APP, 'notes.md'), notes);
    const plan = path.join(home, 'plan.ts');
    fs.writeFileSync(plan, PLAN);
    const result = runAnalyse([APP, '--plan', plan, '--json', ...WINDOW], { home });
    assert.equal(result.status, 0, result.stderr);
    const { model } = splitJsonOutput(result.stdout);
    return { model, html: fs.readFileSync(model.htmlPath, 'utf8') };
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
      shown: [
        { date: '2026-11-25', text: 'exported twice by mistake' },
        { date: '2026-11-20', text: 'Priya: never found the export button' },
      ],
      earlier: 0,
      later: 0,
    });
    assert.deepEqual(feature(model, 'app').notes.shown, [{ date: '2026-11-12', text: 'Sam: starts slowly' }]);
    assert.deepEqual(feature(model, 'calm').notes, { shown: [], earlier: 0, later: 0 });
    assert.deepEqual(model.notes.unmatched, []);
    assert.deepEqual(model.notes.setAside, []);

    const exportRow = html.slice(html.indexOf('<span class="id">export</span>'));
    const row = exportRow.slice(0, exportRow.indexOf('</tr>'));
    assert.match(row, /<details class="notes"><summary>Notes \(2\)<\/summary>/);
    assert.match(row, /<li><span class="note-date">2026-11-20<\/span> Priya: never found the export button<\/li>/);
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
    assert.deepEqual(model.notes.unmatched, []);
  });

  it('attaches notes to a retired feature', () => {
    const { model, html } = analyse('## legacy\n- 2026-11-20, miss it\n');
    assert.deepEqual(feature(model, 'legacy').notes.shown, [{ date: '2026-11-20', text: 'miss it' }]);
    assert.match(html.slice(html.indexOf('id="retired"')), /Notes \(1\)/);
  });

  it('lists a heading that matches no feature in the data notes', () => {
    const { model, html } = analyse('## exprot\n- 2026-11-20, typo heading\n- 2026-11-21, again\n');
    assert.deepEqual(model.notes.unmatched, [{ heading: 'exprot', bullets: 2 }]);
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
    assert.deepEqual(model.notes.setAside, [
      { line: 1, heading: null, text: '- 2026-11-20, before any heading', reason: 'not under a ## feature heading' },
      { line: 3, heading: 'export', text: '- 2026-13-01, month thirteen', reason: 'does not start with a YYYY-MM-DD date' },
      { line: 4, heading: 'export', text: '- Priya said hello', reason: 'does not start with a YYYY-MM-DD date' },
    ]);
    assert.equal(feature(model, 'export').notes.shown.length, 1);
    const dataNotes = html.slice(html.indexOf('id="data-notes"'));
    assert.match(dataNotes, /Note bullets set aside: 3/);
    assert.match(dataNotes, /line 3 \(export\): does not start with a YYYY-MM-DD date: <span class="id">- 2026-13-01, month thirteen<\/span>/);
  });

  it('handles a missing notes.md silently', () => {
    const { model, html } = analyse(undefined);
    assert.equal(model.notes.found, false);
    assert.deepEqual(model.notes.unmatched, []);
    assert.deepEqual(model.notes.setAside, []);
    assert.deepEqual(feature(model, 'export').notes, { shown: [], earlier: 0, later: 0 });
    assert.doesNotMatch(html, /class="notes"/);
    assert.doesNotMatch(html, /Notes headings|Note bullets/);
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
