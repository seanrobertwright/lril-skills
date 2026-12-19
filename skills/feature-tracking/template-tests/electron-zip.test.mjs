import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createBudget, readZip } from '../scripts/lib/zip.mjs';
import { SKIP_WITHOUT_STRIPPING } from '../scripts/test-support.mjs';

// The templates are TypeScript: on a Node.js without type stripping, skip rather than fail to load.
const { MAX_ENTRIES, zip } = SKIP_WITHOUT_STRIPPING ? {} : await import('../templates/electron/zip.ts');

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
});
