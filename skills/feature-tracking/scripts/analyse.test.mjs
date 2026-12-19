import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  FIXTURE_PLAN,
  SKIP_WITHOUT_STRIPPING,
  inboxFor,
  record,
  runAnalyse,
  splitJsonOutput,
  withTempDir,
  writeRunFile,
} from './test-support.mjs';

const APP = 'demo-app';

/** Ends the report window on a fixed day, so records dated December 2026 stay inside it. */
const UNTIL = ['--until', '2026-12-18'];

function feature(model, id) {
  const found = model.features.find((f) => f.id === id);
  assert.ok(found, `feature ${id} in the model`);
  return found;
}

/** A feature's adoption counts and rate, without its interval, bar and state. */
function adoption(f) {
  const { adopters, eligible, rate } = f.measures.adoption;
  return { adopters, eligible, rate };
}

/** Run analyse for APP with the fixture plan (or `plan`) and --json; assert success. */
function analyseJson(home, { plan = FIXTURE_PLAN, extra = [] } = {}) {
  const result = runAnalyse([APP, '--plan', plan, '--json', ...UNTIL, ...extra], { home });
  assert.equal(result.status, 0, result.stderr);
  return { ...splitJsonOutput(result.stdout), stderr: result.stderr };
}

function writePlan(dir, source, name = 'plan.ts') {
  const file = path.join(dir, name);
  fs.writeFileSync(file, source);
  return file;
}

describe('analyse: adoption end to end', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('counts adopters out of all active people, per feature', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events-a.jsonl', [
        record({ install: 'a', name: 'export.started' }),
        record({ install: 'a', name: 'export.finished' }),
        record({ install: 'a', name: 'search.run' }),
      ]);
      writeRunFile(inbox, 'events-b.jsonl', [record({ install: 'b', name: 'search.run' })]);
      writeRunFile(inbox, 'events-c.jsonl', [record({ install: 'c', name: 'app.launched' })]);

      const { model } = analyseJson(home);

      assert.equal(model.app, APP);
      assert.equal(model.people.active, 3);
      assert.deepEqual(adoption(feature(model, 'export')), { adopters: 1, eligible: 3, rate: 1 / 3 });
      assert.deepEqual(adoption(feature(model, 'search')), { adopters: 2, eligible: 3, rate: 2 / 3 });
      assert.deepEqual(adoption(feature(model, 'share')), { adopters: 0, eligible: 3, rate: 0 });
      assert.deepEqual(
        model.features.map((f) => f.id),
        ['export', 'search', 'share'],
        'features keep the plan order',
      );
      assert.equal(feature(model, 'export').description, 'Export the current document to a file');
    });
  });

  it('counts a person by user label when set and by install otherwise', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        // One person, two machines.
        record({ install: 'laptop', user: 'sam', name: 'export.started' }),
        record({ install: 'desktop', user: 'sam', name: 'search.run' }),
        // Two people with no label.
        record({ install: 'x', name: 'search.run' }),
        record({ install: 'y', name: 'app.launched' }),
      ]);

      const { model } = analyseJson(home);

      assert.equal(model.people.active, 3);
      assert.equal(model.people.installs, 4);
      assert.deepEqual(adoption(feature(model, 'search')), { adopters: 2, eligible: 3, rate: 2 / 3 });
      assert.deepEqual(adoption(feature(model, 'export')), { adopters: 1, eligible: 3, rate: 1 / 3 });
    });
  });

  it('counts an install as one person when only some of its records carry the label', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        // Sent before the app called setUser.
        record({ install: 'laptop', run: 'r1', seq: 1, ts: '2026-12-01T09:00:00.000Z', name: 'export.started' }),
        record({ install: 'laptop', run: 'r1', seq: 2, ts: '2026-12-01T10:00:00.000Z', user: ' sam ', name: 'search.run' }),
        // A second tracker in the same install (the main process) that never sets the label.
        record({ install: 'laptop', run: 'r1-main', seq: 1, ts: '2026-12-02T10:00:00.000Z', name: 'app.launched' }),
        // The same person on another machine.
        record({ install: 'desktop', run: 'r2', seq: 1, user: 'sam', name: 'search.run' }),
        // Someone else.
        record({ install: 'x', run: 'r3', seq: 1, name: 'search.run' }),
      ]);

      const { model } = analyseJson(home);

      assert.equal(model.people.active, 2);
      assert.equal(model.people.installs, 3);
      assert.deepEqual(adoption(feature(model, 'export')), { adopters: 1, eligible: 2, rate: 1 / 2 });
      assert.deepEqual(adoption(feature(model, 'search')), { adopters: 2, eligible: 2, rate: 1 });
    });
  });

  it('gives an install\'s unlabelled records its earliest label and keeps each labelled record\'s own', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        record({ install: 'shared', run: 'r1', seq: 1, ts: '2026-12-01T09:00:00.000Z', name: 'export.started' }),
        record({ install: 'shared', run: 'r1', seq: 2, ts: '2026-12-01T10:00:00.000Z', user: 'sam', name: 'app.launched' }),
        record({ install: 'shared', run: 'r2', seq: 1, ts: '2026-12-03T10:00:00.000Z', user: 'alex', name: 'search.run' }),
      ]);

      const { model } = analyseJson(home);

      assert.equal(model.people.active, 2);
      // The unlabelled export goes to sam, the earliest label; alex keeps the search.
      assert.deepEqual(adoption(feature(model, 'export')), { adopters: 1, eligible: 2, rate: 1 / 2 });
      assert.deepEqual(adoption(feature(model, 'search')), { adopters: 1, eligible: 2, rate: 1 / 2 });
    });
  });

  it('leaves out records with dev: true', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        record({ install: 'me', dev: true, name: 'export.started' }),
        record({ install: 'a', name: 'search.run' }),
        record({ install: 'a', dev: true, name: 'export.finished' }),
      ]);

      const { model } = analyseJson(home);

      assert.equal(model.people.active, 1);
      assert.equal(model.inputs.devExcluded, 2);
      assert.deepEqual(adoption(feature(model, 'export')), { adopters: 0, eligible: 1, rate: 0 });
    });
  });

  it('takes the feature from the prefix of name and counts only declared events as a use', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        record({ install: 'a', name: 'export.started' }),
        record({ install: 'b', name: 'export.never-declared' }),
        record({ install: 'c', name: 'exporter.started' }),
      ]);

      const { model } = analyseJson(home);

      assert.equal(model.people.active, 3);
      assert.deepEqual(adoption(feature(model, 'export')), { adopters: 1, eligible: 3, rate: 1 / 3 });
    });
  });

  it('skips and counts lines that are not v1 records', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        record({ install: 'a' }),
        '{not json',
        '[1,2,3]',
        JSON.stringify(record({ v: 2 })),
        JSON.stringify(record({ ts: '2026-13-01T00:00:00Z' })),
        JSON.stringify(record({ ts: 'yesterday' })),
        JSON.stringify(record({ name: 'nodot' })),
        JSON.stringify(record({ dev: 'no' })),
        JSON.stringify(record({ runtime: 'mobile' })),
        JSON.stringify(record({ seq: -1 })),
        JSON.stringify(record({ install: '' })),
        JSON.stringify(record({ props: [] })),
        JSON.stringify(record({ user: 7 })),
        '',
      ]);
      writeRunFile(inbox, 'notes.txt', ['not a run file']);

      const { model } = analyseJson(home);

      assert.equal(model.inputs.files, 1);
      assert.equal(model.inputs.records, 1);
      // The v: 2 record is set aside as a newer schema, not skipped.
      assert.equal(model.inputs.skippedLines, 11);
      assert.deepEqual(model.inputs.newerSchema, { records: 1, versions: [2], moreVersions: false });
      assert.equal(model.people.active, 1);
    });
  });

  it('parses ts as UTC and reports the period the records cover', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        record({ ts: '2026-12-03T23:30:00.000Z' }),
        // No zone: read as UTC, never as process-local time.
        record({ ts: '2026-12-01T00:15:00.000' }),
        record({ ts: '2026-12-02T08:00:00.000+05:00' }),
      ]);

      const { model } = analyseJson(home);

      assert.deepEqual(model.period, { from: '2026-12-01T00:15:00.000Z', to: '2026-12-03T23:30:00.000Z' });
    });
  });

  it('reads the inbox given by --from instead of the default', () => {
    withTempDir((home) => {
      inboxFor(home, APP);
      const elsewhere = path.join(home, 'shared-drive');
      writeRunFile(elsewhere, 'events.jsonl', [record({ install: 'a', name: 'share.copied' })]);

      const { model } = analyseJson(home, { extra: ['--from', elsewhere] });

      assert.equal(model.inputs.folder, path.resolve(elsewhere));
      assert.deepEqual(adoption(feature(model, 'share')), { adopters: 1, eligible: 1, rate: 1 });
    });
  });

  it('reports no active people without dividing by zero', () => {
    withTempDir((home) => {
      inboxFor(home, APP);
      const { model, summary } = analyseJson(home);
      assert.equal(model.people.active, 0);
      assert.deepEqual(adoption(feature(model, 'export')), { adopters: 0, eligible: 0, rate: null });
      assert.match(summary, /No active people/);
    });
  });
});

describe('analyse: report output', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('writes a self-contained HTML report under the app folder and prints a Markdown summary', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        record({ install: 'a', name: 'export.started' }),
        record({ install: 'b', name: 'search.run' }),
      ]);

      const result = runAnalyse([APP, '--plan', FIXTURE_PLAN, ...UNTIL], { home });
      assert.equal(result.status, 0, result.stderr);

      // Without --json, stdout is the chat summary alone.
      assert.doesNotThrow(() => assert.ok(!result.stdout.trimStart().startsWith('{')));
      assert.match(result.stdout, /^# Feature tracking: demo-app/m);
      assert.match(result.stdout, /`export`: 1 of 2 people \(50%\)/);
      assert.match(result.stdout, /`share`: 0 of 2 people \(0%\)/);
      const reportLine = /^Report: (.+)$/m.exec(result.stdout);
      assert.ok(reportLine, 'summary names the report file');
      const htmlPath = reportLine[1].trim();
      assert.equal(path.dirname(htmlPath), path.join(home, APP, 'reports'));

      const html = fs.readFileSync(htmlPath, 'utf8');
      assert.match(html, /^<!DOCTYPE html>/);
      assert.match(html, /Content-Security-Policy/);
      assert.match(html, /Export the current document to a file/);
      assert.match(html, /1 of 2/);
      // Self-contained: no external scripts, stylesheets, images or fonts.
      assert.doesNotMatch(html, /<script/i);
      assert.doesNotMatch(html, /<link\b/i);
      assert.doesNotMatch(html, /\bsrc\s*=/i);
      assert.doesNotMatch(html, /url\(/i);
      assert.doesNotMatch(html, /@import/i);
      // Every link is relative or http(s)/mailto.
      for (const [, href] of html.matchAll(/href="([^"]*)"/g)) {
        assert.match(href, /^(#|https?:|mailto:|[^:]*$)/, href);
      }
      assert.match(html, /Dev builds are excluded/);
    });
  });

  it('with --json, prints the report model and then the summary', () => {
    withTempDir((home) => {
      writeRunFile(inboxFor(home, APP), 'events.jsonl', [record({ install: 'a', name: 'export.started' })]);
      const { model, summary } = analyseJson(home);
      assert.ok(fs.existsSync(model.htmlPath));
      assert.match(summary, /^# Feature tracking: demo-app/m);
      assert.match(summary, new RegExp(`Report: ${model.htmlPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    });
  });

  it('escapes a hostile feature id, event name and description in the HTML', () => {
    withTempDir((home) => {
      // No whitespace: the plan check refuses ids the writers would refuse.
      const hostileFeature = '<img/src=x/onerror=alert(1)>';
      const hostileEvent = '<script>alert("e")</script>';
      const plan = writePlan(
        home,
        `export const plan = {
          ${JSON.stringify(hostileFeature)}: {
            description: ${JSON.stringify('<b onmouseover="x">&bold</b>')},
            added: '0.1.0',
            events: { ${JSON.stringify(hostileEvent)}: {} },
          },
        } as const;\n`,
      );
      writeRunFile(inboxFor(home, APP), 'events.jsonl', [
        record({ install: 'a', name: `${hostileFeature}.${hostileEvent}` }),
      ]);

      const { model } = analyseJson(home, { plan });
      assert.deepEqual(adoption(model.features[0]), { adopters: 1, eligible: 1, rate: 1 });

      const html = fs.readFileSync(model.htmlPath, 'utf8');
      assert.doesNotMatch(html, /<img/i);
      assert.doesNotMatch(html, /<script/i);
      assert.doesNotMatch(html, /<b onmouseover/i);
      assert.match(html, /&lt;img\/src=x\/onerror=alert\(1\)&gt;/);
      assert.match(html, /&lt;script&gt;alert\(&quot;e&quot;\)&lt;\/script&gt;/);
      assert.match(html, /&lt;b onmouseover=&quot;x&quot;&gt;&amp;bold&lt;\/b&gt;/);
    });
  });
});

describe('analyse: boundary checks', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  function expectUsageError(args, pattern, home) {
    const result = runAnalyse(args, { home });
    assert.equal(result.status, 2, `${args.join(' ')}\n${result.stderr}`);
    assert.match(result.stderr, pattern);
    assert.equal(result.stdout, '');
  }

  it('rejects a missing, empty or unsafe app id', () => {
    withTempDir((home) => {
      expectUsageError(['--plan', FIXTURE_PLAN], /app id is required/, home);
      expectUsageError(['', '--plan', FIXTURE_PLAN], /app id/, home);
      expectUsageError(['..', '--plan', FIXTURE_PLAN], /app id/, home);
      expectUsageError(['a/b', '--plan', FIXTURE_PLAN], /app id/, home);
    });
  });

  it('rejects empty, missing or doubled flag values and unknown arguments', () => {
    withTempDir((home) => {
      inboxFor(home, APP);
      expectUsageError([APP, '--plan', FIXTURE_PLAN, '--from'], /--from needs a folder/, home);
      expectUsageError([APP, '--plan', FIXTURE_PLAN, '--from', ''], /--from must not be empty/, home);
      expectUsageError([APP, '--plan', FIXTURE_PLAN, '--from', '   '], /--from must not be empty/, home);
      expectUsageError([APP, '--plan', FIXTURE_PLAN, '--from', '--json'], /--from needs a folder/, home);
      expectUsageError([APP, '--plan', ''], /--plan must not be empty/, home);
      expectUsageError([APP], /--plan is required/, home);
      expectUsageError([APP, '--plan', FIXTURE_PLAN, '--json', '--json'], /--json given twice/, home);
      expectUsageError([APP, '--plan', FIXTURE_PLAN, '--weeks', '8'], /unknown argument "--weeks"/, home);
      expectUsageError([APP, 'other', '--plan', FIXTURE_PLAN], /unexpected argument "other"/, home);
    });
  });

  it('rejects an inbox folder or plan file that does not exist', () => {
    withTempDir((home) => {
      expectUsageError([APP, '--plan', FIXTURE_PLAN], /inbox folder does not exist: .*inbox/, home);
      inboxFor(home, APP);
      const missing = path.join(home, 'nowhere');
      expectUsageError([APP, '--plan', FIXTURE_PLAN, '--from', missing], /--from folder does not exist/, home);
      const file = path.join(home, 'file.txt');
      fs.writeFileSync(file, 'x');
      expectUsageError([APP, '--plan', FIXTURE_PLAN, '--from', file], /--from is not a folder/, home);
      expectUsageError([APP, '--plan', path.join(home, 'plan.ts')], /--plan file does not exist/, home);
    });
  });

  it('rejects an empty FEATURE_TRACKING_HOME', () => {
    expectUsageError([APP, '--plan', FIXTURE_PLAN], /FEATURE_TRACKING_HOME must not be empty/, '');
  });
});

describe('analyse: tracking plan validation', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  function expectPlanError(source, patterns) {
    withTempDir((home) => {
      inboxFor(home, APP);
      const plan = writePlan(home, source);
      const result = runAnalyse([APP, '--plan', plan], { home });
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /tracking plan .* is not valid/);
      for (const pattern of patterns) assert.match(result.stderr, pattern);
    });
  }

  it('rejects a plan with no plan export', () => {
    expectPlanError('export const features = {};\n', [/must export `plan`/]);
  });

  it('rejects a plan with no features', () => {
    expectPlanError('export const plan = {} as const;\n', [/declares no features/]);
  });

  it('names every problem with a feature', () => {
    expectPlanError(
      `export const plan = {
        export: { added: '0.4', events: {} },
        search: { description: '  ', added: 4, events: { run: {} } },
        'has.dot': { description: 'x', added: '1.0.0', events: { 'a.b': {} } },
        share: 'not an object',
      } as const;\n`,
      [
        /export: description must be a non-empty string/,
        /export: added must be a version like 1\.2\.3/,
        /export: events must declare at least one event/,
        /search: description must be a non-empty string/,
        /search: added must be a version like 1\.2\.3/,
        /has\.dot: feature id must not contain "\."/,
        /has\.dot: event id "a\.b" must not contain "\."/,
        /share: must be an object/,
      ],
    );
  });

  it('rejects a plan module that fails to load', () => {
    expectPlanError('export const plan = {\n', [/could not be loaded/]);
  });
});

describe('analyse: Node without type stripping', () => {
  it('exits with a message naming the Node version needed', () => {
    withTempDir((home) => {
      inboxFor(home, APP);
      const result = runAnalyse([APP, '--plan', FIXTURE_PLAN], { home, nodeFlags: ['--no-experimental-strip-types'] });
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /needs Node\.js 22\.18 or newer/);
      assert.match(result.stderr, new RegExp(`This is Node\\.js ${process.version.replaceAll('.', '\\.')}`));
    });
  });
});
