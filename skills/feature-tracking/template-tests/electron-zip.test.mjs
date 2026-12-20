import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { createBudget, readZip } from '../scripts/lib/zip.mjs';
import { SKIP_WITHOUT_STRIPPING } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { MAX_ENTRIES, zip, zipFiles } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/zip.ts');

describe('the Electron export zip encoder', { skip: SKIP_WITHOUT_STRIPPING }, () => {
  it('stops one entry short of 0xffff, which readers take to mean zip64, as the Rust encoder does', () => {
    assert.equal(MAX_ENTRIES, 0xfffe);
    const empty = new Uint8Array(0);
    const tooMany = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ({ name: `e${i}.jsonl`, data: empty }));
    assert.throws(() => zip(tooMany), /more than 65534 entries/);
  });

  it('writes the most entries it allows as an archive the analyser reads', () => {
    const data = new TextEncoder().encode('x');
    const entries = Array.from({ length: MAX_ENTRIES }, (_, i) => ({ name: `e${i}.jsonl`, data }));
    const read = [...readZip(Buffer.from(zip(entries)), () => true, createBudget())];
    assert.equal(read.length, MAX_ENTRIES);
  });

  it('zips files from disk asynchronously into the same archive as from memory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ft-zip-'));
    try {
      const a = 'line one\n'.repeat(1000);
      const b = '';
      writeFileSync(join(dir, 'a.jsonl'), a);
      writeFileSync(join(dir, 'b.jsonl'), b);
      const pending = zipFiles([
        { name: 'a.jsonl', path: join(dir, 'a.jsonl') },
        { name: 'sent/b.jsonl', path: join(dir, 'b.jsonl') },
      ]);
      assert.ok(pending instanceof Promise);
      const fromFiles = await pending;
      const encoder = new TextEncoder();
      const fromMemory = zip([
        { name: 'a.jsonl', data: encoder.encode(a) },
        { name: 'sent/b.jsonl', data: encoder.encode(b) },
      ]);
      assert.deepEqual(Buffer.from(fromFiles), Buffer.from(fromMemory));
      const read = [...readZip(Buffer.from(fromFiles), () => true, createBudget())];
      assert.deepEqual(
        read.map((e) => [e.name, e.data.toString('utf8')]),
        [
          ['a.jsonl', a],
          ['sent/b.jsonl', b],
        ],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses too many files before reading any', async () => {
    const tooMany = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ({ name: `e${i}.jsonl`, path: `missing-${i}` }));
    await assert.rejects(zipFiles(tooMany), /more than 65534 entries/);
  });
});
