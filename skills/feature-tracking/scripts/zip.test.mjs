import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MAX_ARCHIVE_BYTES, ZipError, createBudget, readZip } from './lib/zip.mjs';
import { zipBuffer } from './test-support.mjs';

const CENTRAL_SIG = Buffer.from([0x50, 0x4b, 0x01, 0x02]);

/** Offsets of every central directory header in `buf`, in order. */
function centrals(buf) {
  const out = [];
  for (let i = buf.indexOf(CENTRAL_SIG); i >= 0; i = buf.indexOf(CENTRAL_SIG, i + 1)) out.push(i);
  return out;
}

/** Read every entry of `buf`, as `[name, text]` pairs. */
function readAll(buf, keep, budget) {
  return [...readZip(buf, keep, budget)].map((f) => [f.name, f.data.toString('utf8')]);
}

function throwsZip(fn, pattern) {
  assert.throws(fn, (err) => err instanceof ZipError && pattern.test(err.message), String(pattern));
}

describe('readZip', () => {
  it('reads stored and deflated entries in name order, keeping only what passes the filter', () => {
    const buf = zipBuffer([
      { name: 'b.jsonl', content: 'two\n' },
      { name: 'a.jsonl', content: 'one\n', method: 0 },
      { name: 'c.txt', content: 'skip' },
    ]);
    assert.deepEqual(readAll(buf, (name) => name.endsWith('.jsonl')), [
      ['a.jsonl', 'one\n'],
      ['b.jsonl', 'two\n'],
    ]);
  });

  it('inflates one entry at a time, as the caller asks', () => {
    const buf = zipBuffer([
      { name: 'a.jsonl', content: 'one\n' },
      { name: 'b.jsonl', content: 'two\n' },
    ]);
    // Damage b's data: a is still handed over before b is touched.
    buf[buf.indexOf(Buffer.from('b.jsonl')) + 'b.jsonl'.length] ^= 0xff;
    const it = readZip(buf);
    assert.equal(it.next().value.name, 'a.jsonl');
    assert.throws(() => it.next(), ZipError);
  });

  it('refuses an encrypted entry', () => {
    const buf = zipBuffer([{ name: 'a.jsonl', content: 'x' }]);
    buf.writeUInt16LE(0x0801, centrals(buf)[0] + 8);
    throwsZip(() => readAll(buf), /encrypted/);
  });

  it('refuses an unsupported compression method', () => {
    const buf = zipBuffer([{ name: 'a.jsonl', content: 'x' }]);
    buf.writeUInt16LE(12, centrals(buf)[0] + 10);
    throwsZip(() => readAll(buf), /method 12/);
  });

  it('refuses an entry that inflates past its declared size, stopping at that size', () => {
    const buf = zipBuffer([{ name: 'a.jsonl', content: 'x'.repeat(100000) }]);
    buf.writeUInt32LE(10, centrals(buf)[0] + 24);
    throwsZip(() => readAll(buf), /declared size/);
  });

  it('refuses an entry that unpacks to less than its declared size', () => {
    const deflated = zipBuffer([{ name: 'a.jsonl', content: 'short' }]);
    deflated.writeUInt32LE(50, centrals(deflated)[0] + 24);
    throwsZip(() => readAll(deflated), /not the size its header gives/);
    const stored = zipBuffer([{ name: 'a.jsonl', content: 'short', method: 0 }]);
    stored.writeUInt32LE(50, centrals(stored)[0] + 24);
    throwsZip(() => readAll(stored), /not the size its header gives/);
  });

  it('refuses entries whose local data overlaps or repeats', () => {
    const repeated = zipBuffer([
      { name: 'a.jsonl', content: 'one\n' },
      { name: 'b.jsonl', content: 'two\n' },
    ]);
    // Point b at a's local header: the same bytes, read twice.
    repeated.writeUInt32LE(0, centrals(repeated)[1] + 42);
    throwsZip(() => readAll(repeated), /overlaps/);

    const overlapping = zipBuffer([
      { name: 'a.jsonl', content: 'one\n' },
      { name: 'b.jsonl', content: 'two\n' },
    ]);
    // Stretch a's packed size over b's local header.
    const a = centrals(overlapping)[0];
    overlapping.writeUInt32LE(overlapping.readUInt32LE(a + 20) + 10, a + 20);
    throwsZip(() => readAll(overlapping), /overlaps/);
  });

  it('refuses an archive whose declared sizes pass its total budget, before inflating anything', () => {
    const buf = zipBuffer([
      { name: 'a.jsonl', content: 'one\n' },
      { name: 'b.jsonl', content: 'two\n' },
      { name: 'c.jsonl', content: 'three\n' },
    ]);
    const each = Math.ceil(MAX_ARCHIVE_BYTES / 3) + 1;
    for (const at of centrals(buf)) buf.writeUInt32LE(each, at + 24);
    throwsZip(() => readZip(buf).next(), /more than \d+ bytes/);
  });

  it('shares one budget across archives and refuses the archive that would pass it', () => {
    const budget = createBudget(10);
    const first = zipBuffer([{ name: 'a.jsonl', content: '123456' }]);
    const second = zipBuffer([{ name: 'b.jsonl', content: '7890ab' }]);
    assert.deepEqual(readAll(first, undefined, budget), [['a.jsonl', '123456']]);
    assert.equal(budget.remaining, 4);
    throwsZip(() => readAll(second, undefined, budget), /budget/);
    assert.equal(budget.remaining, 4, 'a refused archive takes nothing from the budget');
    assert.deepEqual(readAll(zipBuffer([{ name: 'c.jsonl', content: '1234' }]), undefined, budget), [['c.jsonl', '1234']]);
  });
});
