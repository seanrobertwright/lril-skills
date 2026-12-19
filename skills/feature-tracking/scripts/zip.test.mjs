import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ZipError, readZip } from './lib/zip.mjs';
import { zipBuffer } from './test-support.mjs';

/** Offset of the first central directory header in `buf`. */
function centralAt(buf) {
  return buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
}

describe('readZip', () => {
  it('reads stored and deflated entries in name order, keeping only what passes the filter', () => {
    const buf = zipBuffer([
      { name: 'b.jsonl', content: 'two\n' },
      { name: 'a.jsonl', content: 'one\n', method: 0 },
      { name: 'c.txt', content: 'skip' },
    ]);
    const files = readZip(buf, (name) => name.endsWith('.jsonl'));
    assert.deepEqual(
      files.map((f) => [f.name, f.data.toString('utf8')]),
      [
        ['a.jsonl', 'one\n'],
        ['b.jsonl', 'two\n'],
      ],
    );
  });

  it('refuses an encrypted entry', () => {
    const buf = zipBuffer([{ name: 'a.jsonl', content: 'x' }]);
    buf.writeUInt16LE(0x0801, centralAt(buf) + 8);
    assert.throws(() => readZip(buf), (err) => err instanceof ZipError && /encrypted/.test(err.message));
  });

  it('refuses an unsupported compression method', () => {
    const buf = zipBuffer([{ name: 'a.jsonl', content: 'x' }]);
    buf.writeUInt16LE(12, centralAt(buf) + 10);
    assert.throws(() => readZip(buf), (err) => err instanceof ZipError && /method 12/.test(err.message));
  });

  it('stops inflating at the size the header gives', () => {
    const buf = zipBuffer([{ name: 'a.jsonl', content: 'x'.repeat(100000) }]);
    buf.writeUInt32LE(10, centralAt(buf) + 24);
    assert.throws(() => readZip(buf), ZipError);
  });
});
