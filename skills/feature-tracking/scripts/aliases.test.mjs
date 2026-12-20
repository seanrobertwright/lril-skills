import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { validatePlan } from './lib/plan.mjs';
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
const UNTIL = ['--until', '2026-11-30'];
const WEEKS = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'];

function ts(day, hour = 10) {
  return `${day}T${String(hour).padStart(2, '0')}:00:00.000Z`;
}

function writePlan(dir, source) {
  const file = path.join(dir, 'plan.ts');
  fs.writeFileSync(file, source);
  return file;
}

function feature(model, id) {
  const found = model.features.find((f) => f.id === id);
  assert.ok(found, `feature ${id} in the model`);
  return found;
}

/** Run analyse with `--json` on `planSource` and `recs`; returns the model and the HTML. */
function analyse(planSource, recs) {
  return withTempDir((home) => {
    writeRunFile(inboxFor(home, APP), 'events.jsonl', recs);
    const plan = writePlan(home, planSource);
    const result = runAnalyse([APP, '--plan', plan, '--json', ...UNTIL], { home });
    assert.equal(result.status, 0, result.stderr);
    const { model, summary } = splitJsonOutput(result.stdout);
    return { model, summary, html: fs.readFileSync(model.htmlPath, 'utf8') };
  });
}

/** One launch per person per week, so each is active and eligible. */
function launches(people, app = '0.5.0') {
  const recs = [];
  for (const p of people) for (const day of WEEKS) recs.push(record({ install: p, ts: ts(day, 9), name: 'app.launched', app }));
  return recs;
}

const APP_FEATURE = `app: { description: 'The app', added: '0.1.0', events: { launched: {} } },`;

describe('analyse: feature and event aliases', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('counts a renamed feature\'s old events toward it', () => {
    const { model } = analyse(
      `export const plan = {
        ${APP_FEATURE}
        calm: { description: 'Calm mode', added: '0.1.0', formerly: ['focus'], events: { entered: {} } },
      } as const;\n`,
      [
        ...launches(['p1', 'p2', 'p3']),
        record({ install: 'p1', ts: ts(WEEKS[0], 11), name: 'focus.entered' }),
        record({ install: 'p2', ts: ts(WEEKS[1], 11), name: 'calm.entered' }),
      ],
    );
    const calm = feature(model, 'calm');
    assert.equal(calm.measures.adoption.adopters, 2);
    assert.equal(calm.measures.adoption.eligible, 3);
    assert.equal(model.features.some((f) => f.id === 'focus'), false);
  });

  it('counts a renamed event under its new name', () => {
    const { model } = analyse(
      `export const plan = {
        ${APP_FEATURE}
        export: {
          description: 'Export', added: '0.1.0',
          success: { start: 'started', finish: 'finished' },
          events: { started: {}, finished: { formerly: ['done'] } },
        },
      } as const;\n`,
      [
        ...launches(['p1', 'p2']),
        record({ install: 'p1', ts: ts(WEEKS[0], 11), name: 'export.started' }),
        record({ install: 'p1', ts: ts(WEEKS[0], 12), name: 'export.done' }),
        record({ install: 'p2', ts: ts(WEEKS[1], 11), name: 'export.started' }),
        record({ install: 'p2', ts: ts(WEEKS[1], 12), name: 'export.finished' }),
      ],
    );
    const completion = feature(model, 'export').measures.completion;
    assert.equal(completion.starts, 2);
    assert.equal(completion.finishes, 2);
  });

  it('counts a person once across a merge with a full-name event alias', () => {
    const { model } = analyse(
      `export const plan = {
        ${APP_FEATURE}
        labels: {
          description: 'Label a document', added: '0.1.0', formerly: ['tags'],
          events: { applied: { formerly: ['tags.added'] }, removed: {} },
        },
      } as const;\n`,
      [
        ...launches(['p1', 'p2', 'p3']),
        // p1 used the old feature and the new one: one adopter, three uses in one week.
        record({ install: 'p1', ts: ts(WEEKS[0], 11), name: 'tags.added' }),
        record({ install: 'p1', ts: ts(WEEKS[0], 12), name: 'labels.applied' }),
        record({ install: 'p1', ts: ts(WEEKS[0], 13), name: 'tags.removed' }),
        // p2 only ever used the old feature.
        record({ install: 'p2', ts: ts(WEEKS[1], 11), name: 'tags.added' }),
      ],
    );
    const labels = feature(model, 'labels');
    assert.equal(labels.measures.adoption.adopters, 2);
    assert.equal(labels.measures.adoption.eligible, 3);
    // p1: 3 uses over 4 active weeks; p2: 1 use over 4 active weeks.
    assert.equal(labels.measures.frequency.value, (3 / 4 + 1 / 4) / 2);
    assert.equal(model.features.some((f) => f.id === 'tags'), false);
  });

  it('counts old-id records only from versions at or after the surviving entry\'s added', () => {
    const { model } = analyse(
      `export const plan = {
        ${APP_FEATURE}
        calm: { description: 'Calm mode', added: '0.5.0', formerly: ['focus'], events: { entered: {} } },
      } as const;\n`,
      [
        ...launches(['p1', 'p2']),
        ...launches(['p3'], '0.4.0'),
        // p3 only ran 0.4.0, below calm's added: neither eligible nor an adopter.
        record({ install: 'p3', ts: ts(WEEKS[0], 11), name: 'focus.entered', app: '0.4.0' }),
        // p1's old-id use on 0.4.0 is dropped; p2's on 0.5.0 counts.
        record({ install: 'p1', ts: ts(WEEKS[0], 11), name: 'focus.entered', app: '0.4.0' }),
        record({ install: 'p2', ts: ts(WEEKS[1], 11), name: 'focus.entered', app: '0.5.0' }),
      ],
    );
    const calm = feature(model, 'calm');
    assert.equal(calm.eligible, 2);
    assert.equal(calm.measures.adoption.adopters, 1);
  });

  it('follows a feature renamed twice through one flat formerly list', () => {
    const { model } = analyse(
      `export const plan = {
        ${APP_FEATURE}
        calm: {
          description: 'Calm mode', added: '0.1.0', formerly: ['zen', 'focus'],
          events: { entered: {}, finished: { formerly: ['done'] } },
        },
      } as const;\n`,
      [
        ...launches(['p1', 'p2', 'p3', 'p4']),
        record({ install: 'p1', ts: ts(WEEKS[0], 11), name: 'zen.entered' }),
        record({ install: 'p2', ts: ts(WEEKS[1], 11), name: 'focus.entered' }),
        record({ install: 'p3', ts: ts(WEEKS[2], 11), name: 'calm.entered' }),
        // An old feature name with an old event name lands on the current pair.
        record({ install: 'p4', ts: ts(WEEKS[2], 11), name: 'zen.done' }),
      ],
    );
    assert.equal(feature(model, 'calm').measures.adoption.adopters, 4);
  });
});

describe('analyse: retired features', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  const PLAN = `export const plan = {
    ${APP_FEATURE}
    search: { description: 'Search', added: '0.1.0', events: { run: {} } },
    legacy: {
      description: 'Old <script>alert(1)</script> exporter', added: '0.1.0', retired: '0.6.0',
      formerly: ['oldexport'], events: { used: {} },
    },
  } as const;\n`;

  function retiredRun() {
    return analyse(PLAN, [
      ...launches(['p1', 'p2']),
      ...launches(['p3'], '0.6.0'),
      // Before retirement: these count.
      record({ install: 'p1', ts: ts(WEEKS[0], 11), name: 'legacy.used', app: '0.5.0' }),
      record({ install: 'p2', ts: ts(WEEKS[1], 11), name: 'oldexport.used', app: '0.5.0' }),
      // At and after retirement: ignored for it.
      record({ install: 'p3', ts: ts(WEEKS[2], 11), name: 'legacy.used', app: '0.6.0' }),
      record({ install: 'p1', ts: ts('2026-11-29', 11), name: 'legacy.used', app: '0.7.0' }),
    ]);
  }

  it('leaves the verdict table and lists its lifetime numbers', () => {
    const { model } = retiredRun();
    assert.equal(model.features.some((f) => f.id === 'legacy'), false);
    assert.deepEqual(
      model.features.map((f) => f.id),
      ['app', 'search'],
    );
    assert.equal(model.retired.length, 1);
    const legacy = model.retired[0];
    assert.equal(legacy.id, 'legacy');
    assert.equal(legacy.retired, '0.6.0');
    assert.equal(legacy.verdict, undefined);
    // p3 only ever ran 0.6.0, so is not eligible; p1's 0.7.0 use is ignored.
    assert.equal(legacy.eligible, 2);
    assert.equal(legacy.measures.adoption.adopters, 2);
    assert.equal(legacy.measures.retention.retained, 0);
    // Exposure ends at the last 0.5.0 record (p1 and p2's launch on 23 November), not at p1's
    // 0.7.0 record on 29 November, which ends the window's exposure for live features.
    assert.equal(legacy.exposureDays, 21);
    assert.equal(feature(model, 'search').exposureDays, 27);
  });

  it('keeps its lifetime numbers once its records are older than the window', () => {
    const OLD = ['2026-06-01', '2026-06-08'];
    const old = [];
    for (const p of ['p1', 'p2']) for (const day of OLD) old.push(record({ install: p, ts: ts(day, 9), name: 'app.launched' }));
    const { model, html } = analyse(PLAN, [
      ...old,
      record({ install: 'p1', ts: ts(OLD[0], 11), name: 'legacy.used' }),
      record({ install: 'p1', ts: ts(OLD[1], 11), name: 'legacy.used' }),
      record({ install: 'p2', ts: ts(OLD[1], 11), name: 'legacy.used' }),
      // In the window, everyone runs a version where `legacy` is retired.
      ...launches(['p1', 'p2', 'p3'], '0.6.0'),
      // After the window's end: never counted.
      record({ install: 'p3', ts: ts('2026-12-07', 11), name: 'legacy.used', app: '0.5.0' }),
    ]);
    const legacy = model.retired[0];
    assert.equal(legacy.eligible, 2);
    assert.equal(legacy.measures.adoption.adopters, 2);
    assert.equal(legacy.measures.retention.retained, 1);
    assert.equal(legacy.exposureDays, 7);
    // Live features still count only the window.
    assert.equal(feature(model, 'search').eligible, 3);
    assert.equal(feature(model, 'app').measures.adoption.adopters, 3);
    const retiredSection = html.slice(html.indexOf('<h2 id="retired">'), html.indexOf('<h2 id="data-notes">'));
    assert.match(retiredSection, /2 of 2 people \(100%\)/);
    assert.match(retiredSection, /lifetime totals/);
    assert.match(retiredSection, /up to the end of the window, however old/);
    // The window sentence must not claim the old records were left out of everything.
    const windowLine = /<p class="meta">Window: ([^<]*)<\/p>/.exec(html)[1];
    assert.match(windowLine, /outside it left out, except that the Retired list also counts those before it/);
  });

  it('shows a Retired list in the report, escaped', () => {
    const { html, summary } = retiredRun();
    assert.match(html, /<h2 id="retired">Retired<\/h2>/);
    const retiredSection = html.slice(html.indexOf('<h2 id="retired">'), html.indexOf('<h2 id="data-notes">'));
    assert.match(retiredSection, /legacy/);
    assert.match(retiredSection, /Retired in 0\.6\.0/);
    assert.match(retiredSection, /2 of 2 people \(100%\)/);
    assert.match(retiredSection, /Old &lt;script&gt;alert\(1\)&lt;\/script&gt; exporter/);
    assert.doesNotMatch(html, /<script>/);
    const table = html.slice(html.indexOf('<table>'), html.indexOf('</table>'));
    assert.doesNotMatch(table, /legacy/);
    assert.match(summary, /Retired: `legacy`/);
  });

  it('never reports aliased names or a retired feature\'s late events as unknown', () => {
    const { model, html } = analyse(
      `export const plan = {
        ${APP_FEATURE}
        export: { description: 'Export', added: '0.1.0', events: { finished: { formerly: ['done'] } } },
        calm: { description: 'Calm', added: '0.1.0', formerly: ['focus'], events: { entered: {} } },
        legacy: { description: 'Legacy', added: '0.1.0', retired: '0.6.0', events: { used: {} } },
      } as const;\n`,
      [
        ...launches(['p1']),
        record({ install: 'p1', ts: ts(WEEKS[0], 11), name: 'export.done' }),
        record({ install: 'p1', ts: ts(WEEKS[0], 12), name: 'focus.entered' }),
        record({ install: 'p1', ts: ts(WEEKS[1], 11), name: 'legacy.used', app: '0.7.0' }),
        // Still unknown, and listed under the name it was sent with.
        record({ install: 'p1', ts: ts(WEEKS[1], 12), name: 'focus.left' }),
        record({ install: 'p1', ts: ts(WEEKS[1], 13), name: 'legacy.other', app: '0.7.0' }),
      ],
    );
    assert.deepEqual(model.unknownEvents, [
      { name: 'focus.left', count: 1 },
      { name: 'legacy.other', count: 1 },
    ]);
    const notes = html.slice(html.indexOf('<h2 id="data-notes">'));
    for (const name of ['export.done', 'focus.entered', 'legacy.used']) assert.doesNotMatch(notes, new RegExp(name.replace('.', '\\.')));
  });

  it('shows no Retired list when nothing is retired', () => {
    const { model, html } = analyse(`export const plan = { ${APP_FEATURE} } as const;\n`, launches(['p1']));
    assert.deepEqual(model.retired, []);
    assert.doesNotMatch(html, /id="retired"/);
  });
});

describe('plan: known names', () => {
  const plan = validatePlan(
    {
      calm: { description: 'Calm', added: '0.1.0', formerly: ['zen', 'focus'], events: { entered: {}, finished: { formerly: ['done'] } } },
      labels: { description: 'Labels', added: '0.1.0', formerly: ['tags'], events: { applied: { formerly: ['tags.added'] } } },
      legacy: { description: 'Legacy', added: '0.1.0', retired: '0.6.0', events: { used: {} } },
    },
    'plan.ts',
  );

  it('resolves aliased names to the current ones', () => {
    assert.equal(plan.resolve('zen.entered'), 'calm.entered');
    assert.equal(plan.resolve('focus.done'), 'calm.finished');
    assert.equal(plan.resolve('calm.done'), 'calm.finished');
    assert.equal(plan.resolve('tags.added'), 'labels.applied');
    assert.equal(plan.resolve('calm.entered'), 'calm.entered');
    assert.equal(plan.resolve('other.thing'), 'other.thing');
  });

  it('knows live, aliased and retired names, and nothing else', () => {
    for (const name of ['calm.entered', 'zen.entered', 'focus.done', 'tags.added', 'legacy.used']) {
      assert.equal(plan.isKnown(name), true, name);
    }
    for (const name of ['calm.left', 'tags.removed', 'zen', 'other.thing', 'legacy.used.x']) {
      assert.equal(plan.isKnown(name), false, name);
    }
  });

  it('keeps retired features apart with their version', () => {
    assert.equal(plan.features.find((f) => f.id === 'legacy').retired, '0.6.0');
    assert.equal(plan.features.find((f) => f.id === 'calm').retired, null);
  });
});

describe('plan: alias, prop and version validation', () => {
  function expectProblems(raw, patterns) {
    assert.throws(
      () => validatePlan(raw, 'plan.ts'),
      (err) => {
        assert.match(err.message, /tracking plan plan\.ts is not valid/);
        for (const pattern of patterns) assert.match(err.message, pattern);
        return true;
      },
    );
  }

  const base = (extra = {}) => ({ description: 'X', added: '0.1.0', events: { used: {} }, ...extra });

  it('rejects an id that is both a live feature and a former id', () => {
    expectProblems({ calm: base({ formerly: ['focus'] }), focus: base() }, [
      /focus is both a live feature and a former id of calm/,
    ]);
  });

  it('rejects a former feature id claimed by two features', () => {
    expectProblems({ calm: base({ formerly: ['focus'] }), quiet: base({ formerly: ['focus'] }) }, [
      /former id focus is claimed by both calm and quiet/,
    ]);
  });

  it('rejects an event name that is both live and a former name', () => {
    expectProblems(
      {
        export: base({ events: { finished: { formerly: ['started'] }, started: {} } }),
        labels: base({ events: { applied: { formerly: ['export.finished'] } } }),
      },
      [
        /export\.started is both a live event and a former name of export\.finished/,
        /export\.finished is both a live event and a former name of labels\.applied/,
      ],
    );
  });

  it('rejects a former event name claimed by two events', () => {
    expectProblems(
      {
        export: base({ events: { finished: { formerly: ['done'] }, closed: { formerly: ['done'] } } }),
        labels: base({ events: { applied: { formerly: ['export.done'] } } }),
      },
      [
        /former name export\.done is claimed by both export\.finished and export\.closed/,
        /former name export\.done is claimed by both export\.finished and labels\.applied/,
      ],
    );
  });

  it('rejects a full former event name that another feature covers through its former id', () => {
    expectProblems(
      {
        calm: base({ formerly: ['focus', 'zen'], events: { entered: {}, finished: { formerly: ['done'] } } }),
        labels: base({ events: { applied: { formerly: ['focus.done'] } } }),
        other: base({ events: { used: { formerly: ['zen.entered'] } } }),
      },
      [
        /former name focus\.done is claimed by both labels\.applied and calm, which lists focus as a former id/,
        /former name zen\.entered is claimed by both other\.used and calm, which lists zen as a former id/,
      ],
    );
    // A full former name under the same feature's own former id is the merge case, and allowed.
    assert.doesNotThrow(() =>
      validatePlan({ labels: base({ formerly: ['tags'], events: { applied: { formerly: ['tags.added'] } } }) }, 'plan.ts'),
    );
  });

  it('rejects malformed formerly lists', () => {
    expectProblems(
      {
        a: base({ formerly: 'focus' }),
        b: base({ formerly: ['', 'x.y', 3] }),
        c: base({ events: { used: { formerly: 'done' } } }),
        d: base({ events: { used: { formerly: ['a.b.c', '.x', 'x.', ''] } } }),
      },
      [
        /a: formerly must be a list of former feature ids/,
        /b: formerly names "", which is not a feature id/,
        /b: formerly names "x\.y", which is not a feature id/,
        /b: formerly names 3, which is not a feature id/,
        /c\.used: formerly must be a list of former event names/,
        /d\.used: formerly names "a\.b\.c", which is neither an event id nor a full event name like feature\.event/,
        /d\.used: formerly names "\.x", which is neither/,
        /d\.used: formerly names "x\.", which is neither/,
        /d\.used: formerly names "", which is neither/,
      ],
    );
  });

  it('rejects unknown prop types', () => {
    expectProblems(
      {
        a: base({
          events: {
            used: { props: { ok: 'string', n: 'number', b: 'boolean', list: ['pdf', 'csv'], bad: 'date', empty: [], mixed: ['a', 1], obj: {} } },
            other: { props: 'format' },
          },
        }),
      },
      [
        /a\.used: prop "bad" has an unknown type "date"; use 'string', 'number', 'boolean' or a list of strings/,
        /a\.used: prop "empty" has an unknown type \[\]/,
        /a\.used: prop "mixed" has an unknown type \["a",1\]/,
        /a\.used: prop "obj" has an unknown type \{\}/,
        /a\.other: props must be an object/,
      ],
    );
    const circular = {};
    circular.self = circular;
    expectProblems({ a: base({ events: { used: { props: { big: 10n, loop: circular } } } }) }, [
      /a\.used: prop "big" has an unknown type 10;/,
      /a\.used: prop "loop" has an unknown type \[object Object\];/,
    ]);
    assert.doesNotThrow(() => validatePlan({ a: base({ events: { used: { props: { ok: 'string', list: ['x'] } } } }) }, 'plan.ts'));
  });

  it('rejects unknown keys on a feature and on an event', () => {
    expectProblems({ a: base({ formery: ['x'], events: { used: { prop: {} } } }) }, [
      /a: unknown key "formery"/,
      /a\.used: unknown key "prop"/,
    ]);
  });

  it('rejects a malformed or out-of-order retired version', () => {
    expectProblems(
      {
        a: base({ retired: '0.6' }),
        b: base({ retired: 6 }),
        c: base({ added: '0.6.0', retired: '0.6.0' }),
        d: base({ added: '0.6.0', retired: '0.5.9' }),
      },
      [
        /a: retired must be a version like 1\.2\.3/,
        /b: retired must be a version like 1\.2\.3/,
        /c: retired \(0\.6\.0\) must be a later version than added \(0\.6\.0\)/,
        /d: retired \(0\.5\.9\) must be a later version than added \(0\.6\.0\)/,
      ],
    );
  });
});
