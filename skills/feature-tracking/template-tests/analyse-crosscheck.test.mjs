import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { FIXTURE_PLAN, inboxFor, runAnalyse, splitJsonOutput, withTempDir } from '../scripts/test-support.mjs';
import { createTracker, startSession } from '../templates/core/track.ts';
import { createRunWriter } from '../templates/electron/writer.ts';

/**
 * The cross-check between the two halves of the skill: run files the logger writes are read, in
 * full, by the real analyse script.
 */
const APP = 'demo-app';
const FIXTURE = fileURLToPath(
  new URL('./fixtures/events-2026-12-18-8d41c0de-5b7a-4c1e-9f00-2a6b3c4d5e6f.jsonl', import.meta.url),
);

function analyse(home) {
  const result = runAnalyse([APP, '--plan', FIXTURE_PLAN, '--json'], { home });
  assert.equal(result.status, 0, result.stderr);
  return splitJsonOutput(result.stdout).model;
}

function adoption(model, id) {
  return model.features.find((f) => f.id === id).adoption;
}

describe('analyse reads what the logger writes', () => {
  it('reads every record of the shared run-file fixture', () => {
    withTempDir((home) => {
      copyFileSync(FIXTURE, join(inboxFor(home, APP), basename(FIXTURE)));

      const model = analyse(home);

      assert.deepEqual(
        { files: model.inputs.files, records: model.inputs.records, skippedLines: model.inputs.skippedLines, devExcluded: model.inputs.devExcluded },
        { files: 1, records: 4, skippedLines: 0, devExcluded: 0 },
      );
      assert.deepEqual(model.period, { from: '2026-12-18T14:03:20.001Z', to: '2026-12-18T14:05:00.000Z' });
      // One install; its first two records carry no user label and its last two carry `sam`.
      assert.deepEqual(model.people, { active: 2, installs: 1 });
      assert.deepEqual(adoption(model, 'export'), { adopters: 2, eligible: 2, rate: 1 });
      assert.deepEqual(adoption(model, 'search'), { adopters: 0, eligible: 2, rate: 0 });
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

      const model = analyse(home);

      assert.ok(model.inputs.files >= 2, 'the size cap split the run into parts');
      assert.equal(model.inputs.records, 4);
      assert.equal(model.inputs.skippedLines, 0);
      assert.deepEqual(model.people, { active: 1, installs: 1 });
      assert.deepEqual(adoption(model, 'export'), { adopters: 1, eligible: 1, rate: 1 });
      assert.deepEqual(adoption(model, 'search'), { adopters: 1, eligible: 1, rate: 1 });
      assert.deepEqual(adoption(model, 'share'), { adopters: 0, eligible: 1, rate: 0 });
    });
  });
});
