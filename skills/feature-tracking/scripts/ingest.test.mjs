import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { MAX_LISTED, readInbox } from './lib/records.mjs';
import {
  FIXTURE_PLAN,
  SKIP_WITHOUT_STRIPPING,
  inboxFor,
  jsonl,
  record,
  runAnalyse,
  splitJsonOutput,
  withTempDir,
  writeRunFile,
  writeZip,
} from './test-support.mjs';

const APP = 'demo-app';

/** Ends the report window on a fixed day, so records dated December 2026 stay inside it. */
const UNTIL = ['--until', '2026-12-18'];

function analyseJson(home, extra = []) {
  const result = runAnalyse([APP, '--plan', FIXTURE_PLAN, '--json', ...UNTIL, ...extra], { home });
  assert.equal(result.status, 0, result.stderr);
  return splitJsonOutput(result.stdout);
}

/** A feature's adoption counts and rate, without its interval, bar and state. */
function adoption(model, id) {
  const { adopters, eligible, rate } = model.features.find((f) => f.id === id).measures.adoption;
  return { adopters, eligible, rate };
}

/** One run's records with explicit seq numbers. */
function run(install, runId, names) {
  return names.map((name, i) => record({ install, run: runId, seq: i + 1, name }));
}

/** The text of the data notes section of a report. */
function dataNotes(html) {
  const start = html.indexOf('<h2 id="data-notes">');
  assert.ok(start >= 0, 'the report has a data notes section');
  return html.slice(start, html.indexOf('</main>', start));
}

describe('ingestion: reading the inbox', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('reads a zip export', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeZip(path.join(inbox, 'usage-sam.zip'), [
        { name: 'events-2026-12-01-r1.jsonl', content: jsonl(run('a', 'r1', ['export.started', 'search.run'])) },
        { name: 'sent/events-2026-11-30-r0.jsonl', content: jsonl(run('a', 'r0', ['share.copied'])), method: 0 },
        { name: 'readme.txt', content: 'not a run file' },
      ]);

      const { model } = analyseJson(home);

      assert.equal(model.inputs.zips, 1);
      assert.equal(model.inputs.files, 2);
      assert.equal(model.inputs.records, 3);
      assert.deepEqual(adoption(model, 'export'), { adopters: 1, eligible: 1, rate: 1 });
      assert.deepEqual(adoption(model, 'share'), { adopters: 1, eligible: 1, rate: 1 });
    });
  });

  it('reads .jsonl files and zips in nested folders', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(path.join(inbox, 'sam', '2026-12'), 'events-r1.jsonl', run('a', 'r1', ['export.started']));
      writeRunFile(path.join(inbox, 'kim'), 'events-r2.jsonl', run('b', 'r2', ['search.run']));
      writeZip(path.join(inbox, 'lee', 'deep', 'er', 'usage.zip'), [
        { name: 'events-r3.jsonl', content: jsonl(run('c', 'r3', ['share.copied'])) },
      ]);

      const { model } = analyseJson(home);

      assert.equal(model.inputs.files, 3);
      assert.equal(model.inputs.zips, 1);
      assert.equal(model.people.active, 3);
      assert.deepEqual(adoption(model, 'share'), { adopters: 1, eligible: 3, rate: 1 / 3 });
    });
  });

  it('reports a zip it cannot read by name and carries on', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      fs.writeFileSync(path.join(inbox, "broken & 'odd'.zip"), 'this is not a zip archive at all');
      const good = jsonl(run('a', 'r1', ['export.started']));
      writeZip(path.join(inbox, 'good.zip'), [{ name: 'events.jsonl', content: good }]);
      // A zip cut short in the middle of its data.
      const whole = fs.readFileSync(path.join(inbox, 'good.zip'));
      fs.mkdirSync(path.join(inbox, 'sub'));
      fs.writeFileSync(path.join(inbox, 'sub', 'cut.zip'), whole.subarray(0, 20));

      const { model } = analyseJson(home);

      assert.deepEqual(
        model.inputs.unreadable.examples.map((u) => u.file),
        ["broken & 'odd'.zip", 'sub/cut.zip'],
      );
      for (const u of model.inputs.unreadable.examples) assert.ok(u.reason.length > 0, 'each has a reason');
      assert.equal(model.inputs.zips, 1);
      assert.equal(model.inputs.records, 1);
      assert.deepEqual(adoption(model, 'export'), { adopters: 1, eligible: 1, rate: 1 });

      const notes = dataNotes(fs.readFileSync(model.htmlPath, 'utf8'));
      assert.match(notes, /broken &amp; &#39;odd&#39;\.zip/);
      assert.match(notes, /sub\/cut\.zip/);
    });
  });

  it('rejects a zip entry whose data does not match its checksum', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeZip(path.join(inbox, 'flipped.zip'), [
        { name: 'events.jsonl', content: jsonl(run('a', 'r1', ['export.started'])), method: 0 },
      ]);
      const file = path.join(inbox, 'flipped.zip');
      const buf = fs.readFileSync(file);
      // Flip one byte of the stored data (just after the 30-byte header and the 12-byte name).
      buf[30 + 'events.jsonl'.length + 2] ^= 0xff;
      fs.writeFileSync(file, buf);

      const { model } = analyseJson(home);

      assert.deepEqual(model.inputs.unreadable.examples.map((u) => u.file), ['flipped.zip']);
      assert.equal(model.inputs.records, 0);
    });
  });

  it('uses none of a zip whose later entry fails, and still reads the rest of the inbox', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeZip(path.join(inbox, 'half.zip'), [
        { name: 'a.jsonl', content: jsonl(run('a', 'r1', ['export.started'])), method: 0 },
        { name: 'b.jsonl', content: jsonl(run('b', 'r2', ['search.run'])), method: 0 },
      ]);
      const file = path.join(inbox, 'half.zip');
      const buf = fs.readFileSync(file);
      buf[buf.indexOf(Buffer.from('b.jsonl')) + 'b.jsonl'.length + 2] ^= 0xff;
      fs.writeFileSync(file, buf);
      writeRunFile(inbox, 'loose.jsonl', run('c', 'r3', ['share.copied']));

      const { model } = analyseJson(home);

      assert.deepEqual(model.inputs.unreadable.examples.map((u) => u.file), ['half.zip']);
      assert.equal(model.inputs.zips, 0);
      assert.equal(model.inputs.files, 1);
      assert.equal(model.inputs.records, 1);
      assert.deepEqual(adoption(model, 'share'), { adopters: 1, eligible: 1, rate: 1 });
    });
  });
});

describe('ingestion: duplicates and conflicts', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('counts the same export dropped twice once', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      const entries = [{ name: 'events-r1.jsonl', content: jsonl(run('a', 'r1', ['export.started', 'export.finished'])) }];
      writeZip(path.join(inbox, 'usage.zip'), entries);
      writeZip(path.join(inbox, 'again', 'usage (1).zip'), entries);

      const { model } = analyseJson(home);

      assert.equal(model.inputs.zips, 2);
      assert.equal(model.inputs.records, 2);
      assert.equal(model.inputs.duplicates, 2);
      assert.equal(model.inputs.conflicts.count, 0);
    });
  });

  it('counts a run sent mid-way and again later once', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      const full = run('a', 'r1', ['export.started', 'export.finished', 'search.run', 'share.copied']);
      writeRunFile(path.join(inbox, 'monday'), 'events-r1.jsonl', full.slice(0, 2));
      writeRunFile(path.join(inbox, 'friday'), 'events-r1.jsonl', full);

      const { model } = analyseJson(home);

      assert.equal(model.inputs.records, 4);
      assert.equal(model.inputs.duplicates, 2);
      assert.equal(model.inputs.conflicts.count, 0);
      assert.deepEqual(adoption(model, 'share'), { adopters: 1, eligible: 1, rate: 1 });
    });
  });

  it('treats records with the same fields in another order as the same record', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      const r = record({ install: 'a', run: 'r1', seq: 1, props: { format: 'pdf', ms: 3 } });
      const reordered = Object.fromEntries(Object.entries({ ...r, props: { ms: 3, format: 'pdf' } }).reverse());
      writeRunFile(inbox, 'a.jsonl', [r]);
      writeRunFile(inbox, 'b.jsonl', [reordered]);

      const { model } = analyseJson(home);

      assert.equal(model.inputs.duplicates, 1);
      assert.equal(model.inputs.conflicts.count, 0);
    });
  });

  it('keeps the first of a conflicting duplicate and reports it', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'a.jsonl', [record({ install: 'a', run: 'r1', seq: 1, name: 'export.started' })]);
      writeRunFile(path.join(inbox, 'z'), 'b.jsonl', [record({ install: 'a', run: 'r1', seq: 1, name: 'share.copied' })]);

      const { model } = analyseJson(home);

      assert.equal(model.inputs.records, 1);
      assert.equal(model.inputs.duplicates, 0);
      assert.equal(model.inputs.conflicts.count, 1);
      assert.deepEqual(model.inputs.conflicts.examples, [
        { install: 'a', run: 'r1', seq: 1, kept: 'a.jsonl', dropped: 'z/b.jsonl' },
      ]);
      assert.deepEqual(adoption(model, 'export'), { adopters: 1, eligible: 1, rate: 1 });
      assert.deepEqual(adoption(model, 'share'), { adopters: 0, eligible: 1, rate: 0 });

      const notes = dataNotes(fs.readFileSync(model.htmlPath, 'utf8'));
      assert.match(notes, /Conflicting duplicates[^<]*: 1/);
      assert.match(notes, /z\/b\.jsonl/);
    });
  });
});

describe('ingestion: bad lines and newer schema', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('skips and counts a truncated last line', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      const lines = run('a', 'r1', ['export.started', 'search.run']).map((r) => JSON.stringify(r));
      const halfWritten = JSON.stringify(record({ install: 'a', run: 'r1', seq: 3 })).slice(0, 40);
      fs.writeFileSync(path.join(inbox, 'events.jsonl'), `${lines.join('\n')}\n${halfWritten}`);

      const { model } = analyseJson(home);

      assert.equal(model.inputs.records, 2);
      assert.equal(model.inputs.skippedLines, 1);
    });
  });

  it('counts a newer-v record read twice once', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      const entries = [{ name: 'e.jsonl', content: jsonl([{ v: 2, what: 'x' }, { v: 2, what: 'y' }]) }];
      writeZip(path.join(inbox, 'usage.zip'), entries);
      writeZip(path.join(inbox, 'usage (1).zip'), entries);

      const { model } = analyseJson(home);

      assert.deepEqual(model.inputs.newerSchema, { records: 2, versions: [2], moreVersions: false });
    });
  });

  it('sets aside and counts records with a newer v, apart from skipped lines', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        record({ install: 'a', name: 'export.started' }),
        // A future logger may change any field, so only v is read.
        { v: 2, when: 'later', what: 'export.started' },
        record({ v: 3, install: 'b', name: 'share.copied' }),
        record({ v: 0 }),
        record({ v: 1.5 }),
        '{"v":',
      ]);

      const { model } = analyseJson(home);

      assert.equal(model.inputs.records, 1);
      assert.deepEqual(model.inputs.newerSchema, { records: 2, versions: [2, 3], moreVersions: false });
      assert.equal(model.inputs.skippedLines, 3);
      assert.equal(model.people.active, 1);
      assert.deepEqual(adoption(model, 'share'), { adopters: 0, eligible: 1, rate: 0 });

      const notes = dataNotes(fs.readFileSync(model.htmlPath, 'utf8'));
      assert.match(notes, /newer schema[^<]*: 2/i);
    });
  });
});

describe('ingestion: readInbox limits', () => {
  it('lists a file over the size limit as unreadable without reading it, and reads the rest', () => {
    withTempDir((dir) => {
      writeRunFile(dir, 'big.jsonl', [record({ install: 'a', run: 'r1', seq: 1 }), record({ install: 'a', run: 'r1', seq: 2 })]);
      writeRunFile(dir, 'small.jsonl', [record({ install: 'b', run: 'r2', seq: 1 })]);
      const small = fs.statSync(path.join(dir, 'small.jsonl')).size;

      const inbox = readInbox(dir, { maxFileBytes: small });

      assert.deepEqual(inbox.unreadable.examples, [{ file: 'big.jsonl', reason: `larger than ${small} bytes` }]);
      assert.equal(inbox.files, 1);
      assert.equal(inbox.records.length, 1);
    });
  });

  it('charges loose run files and unpacked zips to one budget, and lists what would pass it', () => {
    withTempDir((dir) => {
      const a = jsonl([record({ install: 'a', run: 'r1', seq: 1 })]);
      const b = jsonl([record({ install: 'b-longer', run: 'r2', seq: 1 })]);
      const c = jsonl([record({ install: 'c', run: 'r3', seq: 1 })]);
      fs.writeFileSync(path.join(dir, 'a.jsonl'), a);
      fs.writeFileSync(path.join(dir, 'b.jsonl'), b);
      writeZip(path.join(dir, 'c.zip'), [{ name: 'c.jsonl', content: c }]);
      // Room for a.jsonl and c.zip's entry, not for b.jsonl as well.
      const runBytes = Buffer.byteLength(a) + Buffer.byteLength(c);

      const inbox = readInbox(dir, { runBytes });

      assert.deepEqual(inbox.unreadable.examples, [
        { file: 'b.jsonl', reason: `would pass this run's budget of run-file bytes (${Buffer.byteLength(c)} left)` },
      ]);
      assert.deepEqual(
        inbox.records.map((r) => r.install),
        ['a', 'c'],
      );
      assert.equal(inbox.zips, 1);
    });
  });

  it('refuses a zip once loose run files have spent the budget', () => {
    withTempDir((dir) => {
      const a = jsonl([record({ install: 'a', run: 'r1', seq: 1 })]);
      fs.writeFileSync(path.join(dir, 'a.jsonl'), a);
      writeZip(path.join(dir, 'b.zip'), [{ name: 'b.jsonl', content: a }]);

      const inbox = readInbox(dir, { runBytes: Buffer.byteLength(a) });

      assert.equal(inbox.unreadable.count, 1);
      assert.equal(inbox.unreadable.examples[0].file, 'b.zip');
      assert.match(inbox.unreadable.examples[0].reason, /budget of run-file bytes \(0 left\)/);
      assert.equal(inbox.zips, 0);
    });
  });

  it('lists a subfolder it cannot open as unreadable and walks the rest', () => {
    withTempDir((dir) => {
      writeRunFile(path.join(dir, 'locked'), 'a.jsonl', [record({ install: 'a', run: 'r1', seq: 1 })]);
      writeRunFile(path.join(dir, 'open'), 'b.jsonl', [record({ install: 'b', run: 'r2', seq: 1 })]);
      const readDir = (where) => {
        if (path.basename(where) === 'locked') throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        return fs.readdirSync(where, { withFileTypes: true });
      };

      const inbox = readInbox(dir, { readDir });

      assert.deepEqual(inbox.unreadable, { count: 1, examples: [{ file: 'locked/', reason: 'EACCES' }] });
      assert.equal(inbox.records.length, 1);
    });
  });

  it('caps the unreadable and newer-version lists, keeping full counts', () => {
    withTempDir((dir) => {
      const extra = 5;
      for (let i = 0; i < MAX_LISTED + extra; i += 1) {
        fs.writeFileSync(path.join(dir, `bad-${String(i).padStart(3, '0')}.zip`), 'not a zip');
      }
      writeRunFile(
        dir,
        'future.jsonl',
        Array.from({ length: MAX_LISTED + extra }, (_, i) => ({ v: i + 2 })),
      );

      const inbox = readInbox(dir);

      assert.equal(inbox.unreadable.count, MAX_LISTED + extra);
      assert.equal(inbox.unreadable.examples.length, MAX_LISTED);
      assert.equal(inbox.newerSchema.records, MAX_LISTED + extra);
      assert.equal(inbox.newerSchema.versions.length, MAX_LISTED);
      assert.equal(inbox.newerSchema.moreVersions, true);
    });
  });

  it('keeps the smallest newer versions, whatever order they are read in', () => {
    withTempDir((dir) => {
      const extra = 5;
      const total = MAX_LISTED + extra;
      // Largest first, so keeping the first read would keep the wrong ones.
      writeRunFile(dir, 'future.jsonl', Array.from({ length: total }, (_, i) => ({ v: total + 1 - i })));

      const inbox = readInbox(dir);

      assert.deepEqual(inbox.newerSchema.versions, Array.from({ length: MAX_LISTED }, (_, i) => i + 2));
      assert.equal(inbox.newerSchema.moreVersions, true);
    });
  });
});

describe('ingestion: unknown events and data notes', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('counts unknown events only in the window, while the data notes count every record read', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        record({ install: 'a', run: 'r1', seq: 1, name: 'export.cancelled' }),
        // Long before the window.
        record({ install: 'a', run: 'r0', seq: 1, ts: '2025-01-06T10:00:00.000Z', name: 'export.cancelled' }),
        record({ install: 'a', run: 'r0', seq: 2, ts: '2025-01-06T10:00:00.000Z', name: 'old.thing' }),
      ]);

      const { model } = analyseJson(home);

      assert.deepEqual(model.unknownEvents, [{ name: 'export.cancelled', count: 1 }]);
      assert.equal(model.inputs.records, 3);
      assert.equal(model.window.recordsOutside, 2);
    });
  });

  it('lists event names the plan does not declare, with their counts', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      const hostile = 'export.<img src=x onerror=alert(1)>';
      writeRunFile(inbox, 'events.jsonl', [
        record({ install: 'a', name: 'export.started' }),
        record({ install: 'a', name: 'export.cancelled' }),
        record({ install: 'b', name: 'export.cancelled' }),
        record({ install: 'b', name: 'app.launched' }),
        record({ install: 'b', name: hostile }),
        // Dev records never count, here either.
        record({ install: 'me', dev: true, name: 'debug.panel' }),
      ]);

      const { model } = analyseJson(home);

      assert.deepEqual(model.unknownEvents, [
        { name: 'export.cancelled', count: 2 },
        { name: 'app.launched', count: 1 },
        { name: hostile, count: 1 },
      ]);

      const html = fs.readFileSync(model.htmlPath, 'utf8');
      assert.doesNotMatch(html, /<img/i);
      const notes = dataNotes(html);
      assert.match(notes, /export\.cancelled<\/span>: 2/);
      assert.match(notes, /app\.launched<\/span>: 1/);
      assert.match(notes, /export\.&lt;img src=x onerror=alert\(1\)&gt;<\/span>: 1/);
    });
  });

  it('reports the files, zips and records read and the dev records excluded', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      writeRunFile(inbox, 'events.jsonl', [
        record({ install: 'a', run: 'r1', seq: 1 }),
        record({ install: 'me', run: 'r9', seq: 1, dev: true }),
      ]);
      writeZip(path.join(inbox, 'usage.zip'), [{ name: 'e.jsonl', content: jsonl([record({ install: 'b', run: 'r2', seq: 1 })]) }]);

      const { model } = analyseJson(home);

      assert.equal(model.inputs.devExcluded, 1);
      const notes = dataNotes(fs.readFileSync(model.htmlPath, 'utf8'));
      assert.match(notes, /Run files read: 2/);
      assert.match(notes, /Zip exports read: 1/);
      assert.match(notes, /Distinct records kept, after duplicates are dropped: 3/);
      assert.match(notes, /Dev records excluded: 1/);
      assert.match(notes, /Unknown events \(in the window; dev records excluded\): none/);
    });
  });

  it('caps a long unknown-event list in the HTML and says how many more there are', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      const names = Array.from({ length: 60 }, (_, i) => `drift.e${String(i).padStart(2, '0')}`);
      writeRunFile(inbox, 'events.jsonl', names.map((name) => record({ install: 'a', name })));

      const { model } = analyseJson(home);

      assert.equal(model.unknownEvents.length, 60);
      const notes = dataNotes(fs.readFileSync(model.htmlPath, 'utf8'));
      assert.match(notes, /drift\.e49/);
      assert.doesNotMatch(notes, /drift\.e50/);
      assert.match(notes, /and 10 more/);
    });
  });
});
