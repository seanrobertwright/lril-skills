import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
const VERDICT_PLAN = fileURLToPath(new URL('./fixtures/verdict-plan.ts', import.meta.url));

const TRY_BUT_LEAVE = "People try it but don't come back.";
const HARD_TO_FIND = 'People who find it keep using it, so it may be hard to find.';
const FEW_AND_RARE = 'Few people use it, and those who do rarely return.';
const NO_FINISH = "People start it but don't finish.";
const KEEP = 'Every judged measure is at or above its bar.';

// Four ISO weeks of activity, each starting on a Monday.
const WEEKS = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'];
const UNTIL = ['--until', '2026-11-30'];

function ts(day, hour = 10) {
  return `${day}T${String(hour).padStart(2, '0')}:00:00.000Z`;
}

function feature(model, id) {
  const found = model.features.find((f) => f.id === id);
  assert.ok(found, `feature ${id} in the model`);
  return found;
}

function analyseJson(home, plan, extra = UNTIL) {
  const result = runAnalyse([APP, '--plan', plan, '--json', ...extra], { home });
  assert.equal(result.status, 0, result.stderr);
  return splitJsonOutput(result.stdout);
}

function writePlan(dir, source) {
  const file = path.join(dir, 'plan.ts');
  fs.writeFileSync(file, source);
  return file;
}

/**
 * The prototype's invented counts. Nine people, p1 to p9, each active in all four weeks on 0.5.0.
 * p1 to p3 move to 0.6.0 on 20 November, and the last record of all is theirs on 29 November.
 */
function verdictFixture(inbox) {
  const recs = [];
  const versionOf = (p, day) => (p <= 3 && day >= '2026-11-20' ? '0.6.0' : '0.5.0');
  const add = (p, day, name, hour = 10) =>
    recs.push(record({ install: `p${p}`, run: `run-${p}`, ts: ts(day, hour), name, app: versionOf(p, day) }));
  /** `n` uses of `name` by person `p`, spread round robin over the given weeks. */
  const uses = (p, name, n, weeks = WEEKS) => {
    for (let i = 0; i < n; i += 1) add(p, weeks[i % weeks.length], name, 11 + (i % 10));
  };
  const people = [1, 2, 3, 4, 5, 6, 7, 8, 9];

  for (const p of people) for (const day of WEEKS) add(p, day, 'app.launched', 9);
  for (const p of [1, 2, 3]) {
    add(p, '2026-11-20', 'app.launched', 10);
    add(p, '2026-11-29', 'app.launched', 10);
  }

  // search (core): everyone, six times a week, every week.
  for (const p of people) uses(p, 'search.run', 24);
  // export (regular): 7 of 9 start it, 6 come back, median 10 starts over 4 weeks, 41 of 58 finish.
  [10, 10, 10, 10, 8, 9].forEach((n, i) => uses(i + 1, 'export.started', n));
  uses(7, 'export.started', 1, [WEEKS[0]]);
  [7, 7, 7, 7, 6, 6].forEach((n, i) => uses(i + 1, 'export.finished', n));
  uses(7, 'export.finished', 1, [WEEKS[0]]);
  // tags (core): 8 of 9, half come back, 14 uses each over 4 active weeks.
  for (const p of [1, 2, 3, 4]) uses(p, 'tags.added', 14);
  for (const p of [5, 6, 7, 8]) uses(p, 'tags.added', 14, [WEEKS[0]]);
  // templates (regular): 2 of 9, both come back.
  for (const p of [1, 2]) uses(p, 'templates.applied', 6);
  // focus (regular): 1 of 9, never again.
  uses(1, 'focus.entered', 1, [WEEKS[0]]);
  // share-link (added 0.6.0): only p1 to p3 are eligible, from 20 November. p4's use on 0.5.0
  // (a pre-release build) does not count.
  add(1, '2026-11-20', 'share-link.copied', 11);
  add(4, WEEKS[1], 'share-link.copied', 11);
  // comments (regular): 3 of 9, once each.
  for (const p of [1, 2, 3]) uses(p, 'comments.posted', 1, [WEEKS[0]]);
  // import (regular): everyone starts it twice a week, 10 of 72 finish.
  for (const p of people) {
    uses(p, 'import.started', 8);
    uses(p, 'import.finished', p === 1 ? 2 : 1, [WEEKS[0]]);
  }
  // print (core): everyone, once a week.
  for (const p of people) uses(p, 'print.printed', 4);

  writeRunFile(inbox, 'events.jsonl', recs);
}

describe('analyse: verdicts from the prototype counts', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  function fixtureModel() {
    return withTempDir((home) => {
      verdictFixture(inboxFor(home, APP));
      const out = analyseJson(home, VERDICT_PLAN);
      return { ...out, html: fs.readFileSync(out.model.htmlPath, 'utf8') };
    });
  }

  it('gives a firm keep when every measure clearly meets its bar', () => {
    const { model } = fixtureModel();
    const f = feature(model, 'search');
    assert.equal(f.tier, 'core');
    assert.equal(f.eligible, 9);
    assert.equal(f.exposureDays, 27);
    assert.deepEqual(f.verdict, { kind: 'keep', leaning: false, reasons: [KEEP], borderline: [] });
    assert.equal(f.measures.adoption.adopters, 9);
    assert.equal(f.measures.adoption.state, 'meets');
    assert.equal(f.measures.retention.retained, 9);
    assert.equal(f.measures.frequency.value, 6);
    assert.equal(f.measures.frequency.bar, 3);
    assert.equal(f.measures.completion.state, 'not-judged');
  });

  it('gives a leaning keep when a met measure is borderline', () => {
    const { model } = fixtureModel();
    const f = feature(model, 'export');
    assert.deepEqual(f.verdict, { kind: 'keep', leaning: true, reasons: [KEEP], borderline: ['completion'] });
    assert.equal(f.measures.adoption.adopters, 7);
    assert.equal(f.measures.retention.retained, 6);
    assert.equal(f.measures.retention.adopters, 7);
    assert.equal(f.measures.frequency.value, 2.5);
    const c = f.measures.completion;
    assert.equal(c.finishes, 41);
    assert.equal(c.starts, 58);
    assert.equal(c.rate, 41 / 58);
    assert.equal(c.bar, 0.7);
    assert.equal(c.state, 'borderline');
    assert.equal(c.met, true);
  });

  it('carries counts, rate, Wilson interval, bar and state for each rate', () => {
    const { model } = fixtureModel();
    const a = feature(model, 'tags').measures.adoption;
    assert.equal(a.adopters, 8);
    assert.equal(a.eligible, 9);
    assert.equal(a.rate, 8 / 9);
    assert.equal(a.bar, 0.7);
    assert.equal(a.state, 'borderline');
    // 8 of 9 at 90% is about 62% to 97%.
    assert.ok(a.interval.low > 0.62 && a.interval.low < 0.63, String(a.interval.low));
    assert.ok(a.interval.high > 0.97 && a.interval.high < 0.98, String(a.interval.high));
  });

  it('gives a leaning improve, "try but leave", when only retention misses, narrowly', () => {
    const { model } = fixtureModel();
    const f = feature(model, 'tags');
    assert.deepEqual(f.verdict, { kind: 'improve', leaning: true, reasons: [TRY_BUT_LEAVE], borderline: ['retention'] });
    assert.equal(f.measures.retention.retained, 4);
    assert.equal(f.measures.retention.adopters, 8);
    assert.equal(f.measures.frequency.value, 3.5);
    assert.equal(f.measures.frequency.state, 'borderline');
  });

  it('gives a leaning improve, "hard to find", when only adoption misses', () => {
    const { model } = fixtureModel();
    const f = feature(model, 'templates');
    assert.equal(f.tier, 'regular', 'regular is the default tier');
    assert.deepEqual(f.verdict, { kind: 'improve', leaning: true, reasons: [HARD_TO_FIND], borderline: ['adoption'] });
    assert.equal(f.measures.retention.state, 'meets');
    assert.equal(f.measures.frequency.value, 1.5);
  });

  it('gives a leaning cut when the half-bar adoption check is borderline', () => {
    const { model } = fixtureModel();
    const f = feature(model, 'focus');
    assert.equal(f.verdict.kind, 'cut');
    assert.equal(f.verdict.leaning, true);
    assert.ok(f.verdict.borderline.includes('adoption'));
    assert.equal(f.verdict.reasons.length, 1);
  });

  it('counts only people on a version at or above added, from their first qualifying record', () => {
    const { model } = fixtureModel();
    const f = feature(model, 'share-link');
    assert.equal(f.eligible, 3);
    assert.equal(f.exposureDays, 9);
    assert.equal(f.measures.adoption.adopters, 1);
    assert.equal(f.verdict.kind, 'not-enough-data');
    assert.equal(f.verdict.leaning, false);
    assert.deepEqual(f.verdict.reasons, [
      'Only 3 eligible people; at least 5 are needed.',
      'Only 9 days of exposure; at least 14 are needed.',
    ]);
  });

  it('gives "few and rare" and the frequency reason together', () => {
    const { model } = fixtureModel();
    const f = feature(model, 'comments');
    assert.deepEqual(f.verdict, {
      kind: 'improve',
      leaning: false,
      reasons: [FEW_AND_RARE, 'Used less often than a regular feature should be.'],
      borderline: ['adoption', 'retention'],
    });
    assert.equal(f.measures.frequency.state, 'misses');
  });

  it('gives "start but don\'t finish" when completion misses, counting every event as a use', () => {
    const { model } = fixtureModel();
    const f = feature(model, 'import');
    assert.deepEqual(f.verdict, { kind: 'improve', leaning: false, reasons: [NO_FINISH], borderline: [] });
    assert.equal(f.measures.completion.starts, 72);
    assert.equal(f.measures.completion.finishes, 10);
    assert.equal(f.measures.completion.state, 'misses');
    // Starts and finishes both count as uses when success.use is omitted.
    assert.equal(f.measures.frequency.value, 2.25);
  });

  it('gives the frequency reason, naming the tier', () => {
    const { model } = fixtureModel();
    const f = feature(model, 'print');
    assert.deepEqual(f.verdict, {
      kind: 'improve',
      leaning: false,
      reasons: ['Used less often than a core feature should be.'],
      borderline: [],
    });
  });

  it('draws a verdict pill, solid when firm and dashed "Leaning" when leaning, with its reason', () => {
    const { html, summary } = fixtureModel();
    assert.match(html, /<span class="pill keep firm">Keep<\/span>/);
    assert.match(html, /<span class="pill keep leaning">Leaning keep<\/span>/);
    assert.match(html, /<span class="pill improve leaning">Leaning improve<\/span>/);
    assert.match(html, /<span class="pill cut leaning">Leaning cut<\/span>/);
    assert.match(html, /<span class="pill not-enough-data firm">Not enough data<\/span>/);
    assert.match(html, /\.pill\.leaning \{[^}]*dashed/);
    assert.match(html, /People try it but don&#39;t come back\./);
    assert.match(html, /Leaning because borderline: completion/);
    assert.match(html, /8 of 9 · 89%/);
    assert.match(html, /90% range 62% to 97%/);
    assert.match(html, /not judged/);
    assert.match(summary, /`tags`: 8 of 9 people \(89%\) used it\. Leaning improve: People try it but don't come back\./);
    assert.match(summary, /`search`: 9 of 9 people \(100%\) used it\. Keep: Every judged measure is at or above its bar\./);
  });

  it('draws the evidence matrix for every verdict: charts, counts, empty cells, header and legend', () => {
    const { html } = fixtureModel();
    const row = (id) => {
      const start = html.indexOf(`<span class="id">${id}</span>`);
      assert.ok(start >= 0, id);
      return html.slice(html.lastIndexOf('<tr>', start), html.indexOf('</tr>', start));
    };
    for (const id of ['search', 'export', 'tags', 'templates', 'focus', 'share-link', 'comments', 'import', 'print']) {
      const r = row(id);
      assert.match(r, /<svg class="chart" role="img" aria-label="Adoption: \d+% \(\d+ of \d+\), 90% range \d+% to \d+%, bar \d+%, (clearly meets|borderline|clearly misses)"/, id);
      assert.match(r, /<circle class="dot"[^>]*>/, id);
      assert.match(r, /<line class="range"[^>]*>/, id);
      assert.match(r, /<line class="tick"[^>]*>/, id);
      assert.match(r, /<span class="pill /, id);
    }
    // Every fixture feature has fewer than 20 eligible people, so counts come first.
    assert.match(row('tags'), /<span class="count">8 of 9 · 89%<\/span>/);
    assert.match(row('focus'), /<span class="count">1 of 9 · 11%<\/span>/);
    // No completion pair: not judged. One adopter who never returned still has a retention chart.
    assert.match(row('search'), /<td class="measure not-judged"><span class="empty">not judged<\/span><\/td>/);
    assert.match(row('focus'), /aria-label="Retention: 0% \(0 of 1\)/);
    // Frequency: the median coloured by state, with its bar.
    assert.match(row('print'), /<td class="measure misses"><span><span class="value">1<\/span> uses per active week<\/span><span class="bar">bar 3 per week, clearly misses<\/span>/);
    // Header and legend.
    assert.match(html, /<h1>Feature tracking: demo-app<\/h1>/);
    assert.match(html, /Window: the 8 ISO weeks from 2026-10-12 to 2026-11-30/);
    assert.match(html, /9 people active on 9 installs\. \d+ distinct records kept from 1 run file\. Dev builds are excluded\./);
    assert.match(html, /<ul class="legend" aria-label="How to read the charts">/);
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /\sstyle="/i);
  });
});

describe('analyse: verdict rules on their own', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  const PLAN = `export const plan = {
    old: { description: 'An old feature', added: '0.1.0', events: { used: {} } },
  } as const;\n`;

  /** `count` people active in the given days; the first `adopters` use `old` once on the first day. */
  function people(inbox, { count, adopters = 0, days }) {
    const recs = [];
    for (let p = 1; p <= count; p += 1) {
      for (const day of days) recs.push(record({ install: `p${p}`, ts: ts(day), name: 'app.launched', app: '0.5.0' }));
      if (p <= adopters) recs.push(record({ install: `p${p}`, ts: ts(days[0], 11), name: 'old.used', app: '0.5.0' }));
    }
    writeRunFile(inbox, 'events.jsonl', recs);
  }

  it('gives a firm cut when adoption is clearly under half its bar and retention clearly under its bar', () => {
    withTempDir((home) => {
      people(inboxFor(home, APP), { count: 60, adopters: 5, days: [WEEKS[0], WEEKS[3]] });
      const { model } = analyseJson(home, writePlan(home, PLAN));
      const f = feature(model, 'old');
      assert.equal(f.measures.adoption.adopters, 5);
      assert.equal(f.measures.retention.state, 'misses');
      assert.equal(f.verdict.kind, 'cut');
      assert.equal(f.verdict.leaning, false);
      assert.deepEqual(f.verdict.borderline, []);
    });
  });

  it('gives not enough data for too few people', () => {
    withTempDir((home) => {
      people(inboxFor(home, APP), { count: 4, adopters: 4, days: WEEKS });
      const f = feature(analyseJson(home, writePlan(home, PLAN)).model, 'old');
      assert.equal(f.verdict.kind, 'not-enough-data');
      assert.deepEqual(f.verdict.reasons, ['Only 4 eligible people; at least 5 are needed.']);
    });
  });

  it('gives not enough data for too little exposure', () => {
    withTempDir((home) => {
      people(inboxFor(home, APP), { count: 6, adopters: 6, days: ['2026-11-20', '2026-11-29'] });
      const f = feature(analyseJson(home, writePlan(home, PLAN)).model, 'old');
      assert.equal(f.eligible, 6);
      assert.equal(f.verdict.kind, 'not-enough-data');
      assert.deepEqual(f.verdict.reasons, ['Only 9 days of exposure; at least 14 are needed.']);
    });
  });

  it('honours tier defaults and per-feature overrides', () => {
    withTempDir((home) => {
      const plan = writePlan(
        home,
        `export const plan = {
          rare: { description: 'Rare', added: '0.1.0', success: { expect: 'occasional' }, events: { used: {} } },
          tuned: {
            description: 'Tuned', added: '0.1.0',
            success: { adoption: 0.9, retention: 0.5, frequency: 2 },
            events: { used: {} },
          },
          plain: { description: 'Plain', added: '0.1.0', success: { start: 'a', finish: 'b', completion: 0.5 }, events: { a: {}, b: {} } },
        } as const;\n`,
      );
      const recs = [];
      for (let p = 1; p <= 9; p += 1) {
        for (const day of WEEKS) {
          recs.push(record({ install: `p${p}`, ts: ts(day), name: 'rare.used', app: '0.5.0' }));
          recs.push(record({ install: `p${p}`, ts: ts(day), name: 'tuned.used', app: '0.5.0' }));
        }
      }
      writeRunFile(inboxFor(home, APP), 'events.jsonl', recs);
      const { model } = analyseJson(home, plan);

      const rare = feature(model, 'rare');
      assert.equal(rare.tier, 'occasional');
      assert.equal(rare.measures.adoption.bar, 0.2);
      assert.equal(rare.measures.retention.bar, 0.25);
      assert.equal(rare.measures.frequency.bar, null);
      assert.equal(rare.measures.frequency.state, 'not-judged');
      assert.equal(rare.measures.frequency.value, 1);

      const tuned = feature(model, 'tuned');
      assert.equal(tuned.tier, 'regular');
      assert.equal(tuned.measures.adoption.bar, 0.9);
      assert.equal(tuned.measures.retention.bar, 0.5);
      assert.equal(tuned.measures.frequency.bar, 2);
      assert.equal(tuned.measures.frequency.state, 'misses');
      assert.deepEqual(tuned.verdict.reasons, ['Used less often than a regular feature should be.']);

      assert.equal(feature(model, 'plain').measures.completion.bar, 0.5);
    });
  });
});

describe('analyse: success and window checks', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  function expectError(home, args, patterns) {
    const result = runAnalyse(args, { home });
    assert.equal(result.status, 2, result.stderr);
    for (const pattern of patterns) assert.match(result.stderr, pattern);
    assert.equal(result.stdout, '');
  }

  it('rejects an unknown tier and every other bad success entry', () => {
    withTempDir((home) => {
      inboxFor(home, APP);
      const plan = writePlan(
        home,
        `export const plan = {
          a: { description: 'A', added: '0.1.0', success: { expect: 'daily' }, events: { x: {} } },
          b: { description: 'B', added: '0.1.0', success: { use: ['nope'], start: 'x' }, events: { x: {} } },
          c: { description: 'C', added: '0.1.0', success: { adoption: 1.5, frequency: 0, completion: 0.5, colour: 'red' }, events: { x: {} } },
          d: { description: 'D', added: '0.1.0', success: { use: [] }, events: { x: {} } },
          e: { description: 'E', added: '0.1.0', success: 'core', events: { x: {} } },
        } as const;\n`,
      );
      expectError(home, [APP, '--plan', plan], [
        /tracking plan .* is not valid/,
        /a: success\.expect must be core, regular or occasional, not "daily"/,
        /b: success\.use names an undeclared event "nope"/,
        /b: success\.start and success\.finish must be given together/,
        /c: success\.adoption must be a number above 0 and at most 1/,
        /c: success\.frequency must be a number above 0/,
        /c: success\.completion needs success\.start and success\.finish/,
        /c: success has an unknown key "colour"/,
        /d: success\.use must list at least one event/,
        /e: success must be an object/,
      ]);
    });
  });

  it('rejects a malformed window or end date with a clear message', () => {
    withTempDir((home) => {
      inboxFor(home, APP);
      const base = [APP, '--plan', VERDICT_PLAN];
      for (const bad of ['0', 'abc', '1.5', '-2', '105', '']) {
        expectError(home, [...base, '--window', bad], [/--window must/]);
      }
      expectError(home, [...base, '--window', '4', '--window', '5'], [/--window given twice/]);
      for (const bad of ['2026-13-01', '2026-02-30', 'yesterday', '2026-1-5', '2026-12-18T00:00:00Z']) {
        expectError(home, [...base, '--until', bad], [new RegExp(`--until must be a date like 2026-12-18, not "${bad}"`)]);
      }
    });
  });

  it('counts only records inside the trailing ISO weeks', () => {
    withTempDir((home) => {
      writeRunFile(inboxFor(home, APP), 'events.jsonl', [
        // Sunday of the week before the window.
        record({ install: 'old', ts: ts('2026-11-15', 23), name: 'search.run' }),
        // Monday that starts the two-week window ending on 2026-11-30.
        record({ install: 'a', ts: ts('2026-11-23', 0), name: 'search.run' }),
        record({ install: 'b', ts: ts('2026-11-30', 23), name: 'app.launched' }),
        // The day after --until.
        record({ install: 'late', ts: ts('2026-12-01', 0), name: 'search.run' }),
      ]);
      const { model } = analyseJson(home, VERDICT_PLAN, ['--window', '2', '--until', '2026-11-30']);
      assert.deepEqual(model.window, { weeks: 2, from: '2026-11-23', to: '2026-11-30', days: 8, recordsOutside: 2 });
      assert.equal(model.people.active, 2);
      assert.equal(feature(model, 'search').measures.adoption.adopters, 1);
      assert.equal(feature(model, 'search').eligible, 2);
    });
  });

  it('defaults to the trailing eight ISO weeks', () => {
    withTempDir((home) => {
      writeRunFile(inboxFor(home, APP), 'events.jsonl', [record({ install: 'a', ts: ts('2026-11-30') })]);
      const { model } = analyseJson(home, VERDICT_PLAN, ['--until', '2026-12-18']);
      assert.deepEqual(model.window, { weeks: 8, from: '2026-10-26', to: '2026-12-18', days: 54, recordsOutside: 0 });
    });
  });
});
