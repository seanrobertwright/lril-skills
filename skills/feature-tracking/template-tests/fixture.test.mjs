import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { v1Problem } from './v1-format.mjs';
import { SKIP_WITHOUT_STRIPPING } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { createRunWriter } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/writer.ts');

/**
 * The shared run-file fixture. `analyse-crosscheck.test.mjs` runs the analyse script over this
 * same file, so a file the writer produces is known to be one the analyse script reads.
 */
const RUN = '8d41c0de-5b7a-4c1e-9f00-2a6b3c4d5e6f';
const FIXTURE_NAME = `events-2026-12-18-${RUN}.jsonl`;
const FIXTURE = new URL(`./fixtures/${FIXTURE_NAME}`, import.meta.url);

describe('shared v1 run-file fixture', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  const text = readFileSync(FIXTURE, 'utf8');
  const records = text.split('\n').filter(Boolean).map((line) => JSON.parse(line));

  it('holds only v1 records, one per line, ending in a newline', () => {
    assert.ok(text.endsWith('\n'));
    assert.ok(records.length > 0);
    for (const record of records) assert.equal(v1Problem(record), null, JSON.stringify(record));
  });

  it('covers an event with no props, a user label, and an undeclared event', () => {
    assert.ok(records.some((r) => Object.keys(r.props).length === 0));
    assert.ok(records.some((r) => Object.hasOwn(r, 'user')));
    assert.ok(records.some((r) => r.name === 'nobody.declared-this'));
  });

  it('is byte for byte what the Electron writer writes for the same records', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ft-fixture-'));
    try {
      const writer = createRunWriter({ dir, run: RUN, startedAt: Date.UTC(2026, 11, 18, 14, 3, 20) });
      for (const record of records) writer.append(record);
      writer.close();
      assert.equal(writer.currentFile(), join(dir, FIXTURE_NAME));
      assert.deepEqual(readFileSync(writer.currentFile()), readFileSync(FIXTURE));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * The Tauri run-file fixture, recorded by the Rust writer's cargo test
 * (`tauri-writer/tests/fixture.rs`), which also checks the writer still produces it byte for
 * byte. `analyse-crosscheck.test.mjs` runs the analyse script over it.
 */
describe('Tauri v1 run-file fixture', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  const run = '5a7e1b2c-3d4f-4a6b-8c9d-0e1f2a3b4c5d';
  const text = readFileSync(new URL(`./fixtures/events-2026-12-18-${run}.jsonl`, import.meta.url), 'utf8');
  const records = text.split('\n').filter(Boolean).map((line) => JSON.parse(line));

  it('holds only v1 records of one Tauri run, seq counting from 1, ending in a newline', () => {
    assert.ok(text.endsWith('\n'));
    assert.ok(records.length > 0);
    for (const record of records) assert.equal(v1Problem(record), null, JSON.stringify(record));
    assert.ok(records.every((r) => r.runtime === 'tauri' && r.run === run));
    assert.deepEqual(records.map((r) => r.seq), records.map((_, i) => i + 1));
  });

  it('covers an event with no props, a user label, and an undeclared event', () => {
    assert.ok(records.some((r) => Object.keys(r.props).length === 0));
    assert.ok(records.some((r) => Object.hasOwn(r, 'user')));
    assert.ok(records.some((r) => r.name === 'nobody.declared-this'));
  });
});
