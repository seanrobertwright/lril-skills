/**
 * A small zip reader built on Node's zlib, enough for the exports the app writes: entries that
 * are stored or deflated, with no encryption and no zip64. The archive is read from memory and
 * nothing is written to disk, so entry names are only ever labels.
 *
 * Guards against hostile archives:
 * - Before anything is inflated, every entry's local header and data must lie inside the archive
 *   and before the central directory, and no two entries' ranges may overlap or repeat.
 * - Before anything is inflated, the declared sizes of the kept entries must fit within
 *   MAX_ENTRY_BYTES each, MAX_ARCHIVE_BYTES together, and what is left of the caller's budget.
 * - Each entry is inflated to at most its declared size, must come out exactly that size and
 *   must match its checksum; its bytes are then charged to the budget.
 *
 * Every check that fails throws a ZipError saying what is wrong, so the caller can report the
 * archive by name and move on.
 */

import zlib from 'node:zlib';

export class ZipError extends Error {}

const END_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const END_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_COMMENT = 0xffff;

/** The largest single entry, unpacked, the reader will inflate. */
export const MAX_ENTRY_BYTES = 256 * 1024 * 1024;

/** The most one archive may unpack to, all its kept entries together. */
export const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;

/**
 * The most run-file text a whole inbox run may read, loose `.jsonl` files and unpacked zip entries
 * together (see records.mjs `readInbox`), and the default budget of a readZip call.
 */
export const MAX_RUN_BYTES = 512 * 1024 * 1024;

/** A budget of run-file bytes, shared by every readZip call it is passed to and by its caller. */
export function createBudget(bytes = MAX_RUN_BYTES) {
  return { remaining: bytes };
}

function findEnd(buf) {
  const lowest = Math.max(0, buf.length - END_SIZE - MAX_COMMENT);
  for (let i = buf.length - END_SIZE; i >= lowest; i -= 1) {
    if (buf.readUInt32LE(i) === END_SIG) return i;
  }
  throw new ZipError('not a zip archive (no end-of-archive record)');
}

function label(entry) {
  return `entry ${JSON.stringify(entry.name)}`;
}

/**
 * The central directory: one `{ name, flags, method, crc, packedSize, size, localOffset,
 * dataStart }` per entry, with every entry's local range checked to lie inside the archive and
 * to overlap no other.
 */
function centralDirectory(buf) {
  const end = findEnd(buf);
  const total = buf.readUInt16LE(end + 10);
  const size = buf.readUInt32LE(end + 12);
  const offset = buf.readUInt32LE(end + 16);
  if (total === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new ZipError('zip64 archives are not supported');
  }
  if (offset + size > end) throw new ZipError('the central directory lies outside the archive');

  const entries = [];
  let p = offset;
  for (let n = 0; n < total; n += 1) {
    if (p + CENTRAL_SIZE > end || buf.readUInt32LE(p) !== CENTRAL_SIG) {
      throw new ZipError('the central directory is damaged');
    }
    const nameLength = buf.readUInt16LE(p + 28);
    const extraLength = buf.readUInt16LE(p + 30);
    const commentLength = buf.readUInt16LE(p + 32);
    if (p + CENTRAL_SIZE + nameLength > end) throw new ZipError('the central directory is damaged');
    entries.push({
      name: buf.toString('utf8', p + CENTRAL_SIZE, p + CENTRAL_SIZE + nameLength),
      flags: buf.readUInt16LE(p + 8),
      method: buf.readUInt16LE(p + 10),
      crc: buf.readUInt32LE(p + 16),
      packedSize: buf.readUInt32LE(p + 20),
      size: buf.readUInt32LE(p + 24),
      localOffset: buf.readUInt32LE(p + 42),
    });
    p += CENTRAL_SIZE + nameLength + extraLength + commentLength;
  }

  for (const entry of entries) {
    const at = entry.localOffset;
    if (at + LOCAL_SIZE > offset || buf.readUInt32LE(at) !== LOCAL_SIG) {
      throw new ZipError(`${label(entry)} has no local header`);
    }
    entry.dataStart = at + LOCAL_SIZE + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    if (entry.dataStart + entry.packedSize > offset) throw new ZipError(`${label(entry)} is cut short`);
  }
  const ranges = [...entries].sort((a, b) => a.localOffset - b.localOffset);
  for (let i = 1; i < ranges.length; i += 1) {
    const before = ranges[i - 1];
    if (ranges[i].localOffset < before.dataStart + before.packedSize) {
      throw new ZipError(`${label(ranges[i])} overlaps ${label(before)}`);
    }
  }
  return entries;
}

function unpack(buf, entry) {
  if (entry.flags & 0x1) throw new ZipError(`${label(entry)} is encrypted`);
  const packed = buf.subarray(entry.dataStart, entry.dataStart + entry.packedSize);
  let data;
  if (entry.method === 0) {
    data = packed;
  } else if (entry.method === 8) {
    try {
      data = zlib.inflateRawSync(packed, { maxOutputLength: Math.max(1, entry.size) });
    } catch (err) {
      throw new ZipError(`${label(entry)} does not inflate to its declared size: ${err.message}`);
    }
  } else {
    throw new ZipError(`${label(entry)} uses compression method ${entry.method}, which is not supported`);
  }
  if (data.length !== entry.size) throw new ZipError(`${label(entry)} is not the size its header gives`);
  if (zlib.crc32(data) >>> 0 !== entry.crc) throw new ZipError(`${label(entry)} fails its checksum`);
  return data;
}

/**
 * The files in a zip archive held in `buf` whose names pass `keep`, yielded one at a time as
 * `{ name, data }` in name order; directory entries are left out. Each entry is inflated only
 * when the caller asks for it, and its size is taken from `budget`. Throws a ZipError if the
 * archive, any kept entry, or the budget fails a check; the caller should then discard what it
 * took from this archive.
 */
export function* readZip(buf, keep = () => true, budget = createBudget()) {
  const kept = centralDirectory(buf)
    .filter((entry) => !entry.name.endsWith('/') && keep(entry.name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  let declared = 0;
  for (const entry of kept) {
    if (entry.size > MAX_ENTRY_BYTES) throw new ZipError(`${label(entry)} is larger than ${MAX_ENTRY_BYTES} bytes`);
    declared += entry.size;
  }
  if (declared > MAX_ARCHIVE_BYTES) throw new ZipError(`the archive unpacks to more than ${MAX_ARCHIVE_BYTES} bytes`);
  if (declared > budget.remaining) {
    throw new ZipError(`the archive would pass this run's budget of run-file bytes (${budget.remaining} left)`);
  }

  for (const entry of kept) {
    const data = unpack(buf, entry);
    budget.remaining -= data.length;
    yield { name: entry.name, data };
  }
}
