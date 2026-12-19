import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { SKIP_WITHOUT_STRIPPING, FIXTURE_PLAN, inboxFor, runAnalyse, splitJsonOutput, withTempDir } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { createTracker, startSession } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/core/track.ts');
const { createRunWriter } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/writer.ts');

/**
 * The cross-check between the two halves of the skill: run files the logger writes are read, in
 * full, by the real analyse script.
 */
const APP = 'demo-app';
const FIXTURE = fileURLToPath(
  new URL('./fixtures/events-2026-12-18-8d41c0de-5b7a-4c1e-9f00-2a6b3c4d5e6f.jsonl', import.meta.url),
);
/** Recorded by the cargo test in `tauri-writer/tests/fixture.rs`, which checks it still matches. */
const TAURI_FIXTURE = fileURLToPath(
  new URL('./fixtures/events-2026-12-18-5a7e1b2c-3d4f-4a6b-8c9d-0e1f2a3b4c5d.jsonl', import.meta.url),
);
/** The export zip of that run, recorded by the same cargo test. */
const TAURI_EXPORT = fileURLToPath(new URL('./fixtures/export-5a7e1b2c-3d4f-4a6b-8c9d-0e1f2a3b4c5d.zip', import.meta.url));

/** Run analyse with its report window pinned to end on `until`, so the result never depends on today. */
function analyse(home, until) {
  const result = runAnalyse([APP, '--plan', FIXTURE_PLAN, '--json', '--until', until], { home });
  assert.equal(result.status, 0, result.stderr);
  const model = splitJsonOutput(result.stdout).model;
  assert.equal(model.window.to, until);
  assert.equal(model.window.recordsOutside, 0, 'every record falls inside the pinned window');
  return model;
}

/** A feature's adoption counts, without the interval and bar the verdict rules add. */
function adoption(model, id) {
  const { adopters, eligible, rate } = model.features.find((f) => f.id === id).measures.adoption;
  return { adopters, eligible, rate };
}

/** What ingestion read, and every way it could have dropped or doubted a record. */
function readCounts(model) {
  const { inputs } = model;
  return {
    records: inputs.records,
    skippedLines: inputs.skippedLines,
    duplicates: inputs.duplicates,
    conflicts: inputs.conflicts.count,
    unreadable: inputs.unreadable.count,
    newerSchema: inputs.newerSchema.records,
    devExcluded: inputs.devExcluded,
  };
}

const NOTHING_DROPPED = { skippedLines: 0, duplicates: 0, conflicts: 0, unreadable: 0, newerSchema: 0, devExcluded: 0 };

describe('analyse reads what the logger writes', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('reads every record of the shared run-file fixture', () => {
    withTempDir((home) => {
      copyFileSync(FIXTURE, join(inboxFor(home, APP), basename(FIXTURE)));

      const model = analyse(home, '2026-12-18');

      assert.equal(model.inputs.files, 1);
      assert.deepEqual(readCounts(model), { records: 4, ...NOTHING_DROPPED });
      assert.deepEqual(model.period, { from: '2026-12-18T14:03:20.001Z', to: '2026-12-18T14:05:00.000Z' });
      // One install; its first two records carry no user label and its last two carry `sam`, so
      // all four count toward `sam`: one person.
      assert.deepEqual(model.people, { active: 1, installs: 1 });
      assert.deepEqual(adoption(model, 'export'), { adopters: 1, eligible: 1, rate: 1 });
      assert.deepEqual(adoption(model, 'search'), { adopters: 0, eligible: 1, rate: 0 });
      // Events the plan does not declare are read and listed, not dropped.
      assert.deepEqual(model.unknownEvents, [
        { name: 'app.opened', count: 1 },
        { name: 'nobody.declared-this', count: 1 },
      ]);
    });
  });

  it('reads every record of the run file the Rust (Tauri) writer recorded', () => {
    withTempDir((home) => {
      copyFileSync(TAURI_FIXTURE, join(inboxFor(home, APP), basename(TAURI_FIXTURE)));

      const model = analyse(home, '2026-12-18');

      assert.equal(model.inputs.files, 1);
      assert.deepEqual(readCounts(model), { records: 4, ...NOTHING_DROPPED });
      assert.deepEqual(model.period, { from: '2026-12-18T14:03:20.001Z', to: '2026-12-18T14:03:26.500Z' });
      // Two records came from the webview with no user label; the two Rust-side ones carry `sam`.
      // One install, so all four count toward `sam`.
      assert.deepEqual(model.people, { active: 1, installs: 1 });
      assert.deepEqual(adoption(model, 'export'), { adopters: 1, eligible: 1, rate: 1 });
      assert.deepEqual(adoption(model, 'search'), { adopters: 0, eligible: 1, rate: 0 });
      assert.deepEqual(model.unknownEvents, [
        { name: 'app.opened', count: 1 },
        { name: 'nobody.declared-this', count: 1 },
      ]);
    });
  });

  it('reads a run file the core and the Electron writer produce, with parts', () => {
    withTempDir((home) => {
      const inbox = inboxFor(home, APP);
      let stored = null;
      const ids = startSession({ store: { read: () => stored, write: (id) => (stored = id) } });
      const session = { ...ids, app: '0.5.0', os: 'windows 11', runtime: 'electron', dev: false };
      const startedAt = Date.UTC(2026, 11, 1, 10, 0, 0);
      let clock = startedAt;
      const writer = createRunWriter({ dir: inbox, run: session.run, startedAt, maxBytes: 600 });
      const tracker = createTracker({ sink: writer, session, enabled: () => true, now: () => (clock += 1000) });

      tracker.track('export.started', { format: 'pdf' });
      tracker.track('export.finished', { format: 'pdf', ms: 412 });
      tracker.track('search.run', { hits: 3 });
      tracker.track('nobody.declared-this');
      writer.close();

      const model = analyse(home, '2026-12-01');

      assert.ok(model.inputs.files >= 2, 'the size cap split the run into parts');
      assert.deepEqual(readCounts(model), { records: 4, ...NOTHING_DROPPED });
      assert.deepEqual(model.people, { active: 1, installs: 1 });
      assert.deepEqual(adoption(model, 'export'), { adopters: 1, eligible: 1, rate: 1 });
      assert.deepEqual(adoption(model, 'search'), { adopters: 1, eligible: 1, rate: 1 });
      assert.deepEqual(adoption(model, 'share'), { adopters: 0, eligible: 1, rate: 0 });
      assert.deepEqual(model.unknownEvents, [{ name: 'nobody.declared-this', count: 1 }]);
    });
  });

  it('reads the export zip the Rust (Tauri) writer recorded', () => {
    withTempDir((home) => {
      copyFileSync(TAURI_EXPORT, join(inboxFor(home, APP), basename(TAURI_EXPORT)));

      const model = analyse(home, '2026-12-18');

      assert.equal(model.inputs.zips, 1);
      assert.equal(model.inputs.files, 1);
      assert.deepEqual(readCounts(model), { records: 4, ...NOTHING_DROPPED });
      assert.deepEqual(model.people, { active: 1, installs: 1 });
      assert.deepEqual(adoption(model, 'export'), { adopters: 1, eligible: 1, rate: 1 });
    });
  });

  it('reads the export zip the Electron writer produces, sent and current files included', async () => {
    const logs = mkdtempSync(join(tmpdir(), 'ft-crosscheck-logs-'));
    try {
      let stored = null;
      const ids = startSession({ store: { read: () => stored, write: (id) => (stored = id) } });
      const session = { ...ids, app: '0.5.0', os: 'windows 11', runtime: 'electron', dev: false };
      const startedAt = Date.UTC(2026, 11, 1, 10, 0, 0);
      let clock = startedAt;
      const writer = createRunWriter({ dir: logs, run: session.run, startedAt, maxBytes: 600 });
      const tracker = createTracker({ sink: writer, session, enabled: () => true, now: () => (clock += 1000) });
      tracker.track('export.started', { format: 'pdf' });
      tracker.track('export.finished', { format: 'pdf', ms: 412 });
      tracker.track('search.run', { hits: 3 });
      // One finished part goes to sent/, as after an upload; the export still holds it.
      const [batch] = await writer.finished();
      await writer.markSent(batch);
      tracker.track('nobody.declared-this');
      const exported = await writer.export();
      writer.close();

      withTempDir((home) => {
        writeFileSync(join(inboxFor(home, APP), 'usage-data.zip'), exported);

        const model = analyse(home, '2026-12-01');

        assert.equal(model.inputs.zips, 1);
        assert.ok(model.inputs.files >= 2, 'the size cap split the run into parts');
        assert.deepEqual(readCounts(model), { records: 4, ...NOTHING_DROPPED });
        assert.deepEqual(model.people, { active: 1, installs: 1 });
        assert.deepEqual(adoption(model, 'export'), { adopters: 1, eligible: 1, rate: 1 });
        assert.deepEqual(adoption(model, 'search'), { adopters: 1, eligible: 1, rate: 1 });
        assert.deepEqual(model.unknownEvents, [{ name: 'nobody.declared-this', count: 1 }]);
      });
    } finally {
      rmSync(logs, { recursive: true, force: true });
    }
  });
});
