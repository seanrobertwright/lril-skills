/**
 * A small zip reader built on Node's zlib, enough for the exports the app writes: entries that
 * are stored or deflated, with no encryption and no zip64. The archive is read from memory and
 * nothing is written to disk, so entry names are only ever labels.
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

/** The largest entry, unpacked, the reader will inflate: a guard against zip bombs. */
export const MAX_ENTRY_BYTES = 512 * 1024 * 1024;

function findEnd(buf) {
  const lowest = Math.max(0, buf.length - END_SIZE - MAX_COMMENT);
  for (let i = buf.length - END_SIZE; i >= lowest; i -= 1) {
    if (buf.readUInt32LE(i) === END_SIG) return i;
  }
  throw new ZipError('not a zip archive (no end-of-archive record)');
}

/** The central directory: one `{ name, flags, method, crc, packedSize, size, localOffset }` per entry. */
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
  return entries;
}

function unpack(buf, entry) {
  const label = `entry ${JSON.stringify(entry.name)}`;
  if (entry.flags & 0x1) throw new ZipError(`${label} is encrypted`);
  const at = entry.localOffset;
  if (at + LOCAL_SIZE > buf.length || buf.readUInt32LE(at) !== LOCAL_SIG) {
    throw new ZipError(`${label} has no local header`);
  }
  const start = at + LOCAL_SIZE + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  if (start + entry.packedSize > buf.length) throw new ZipError(`${label} is cut short`);
  const packed = buf.subarray(start, start + entry.packedSize);
  if (entry.size > MAX_ENTRY_BYTES) throw new ZipError(`${label} is larger than ${MAX_ENTRY_BYTES} bytes`);

  let data;
  if (entry.method === 0) {
    data = packed;
  } else if (entry.method === 8) {
    try {
      data = zlib.inflateRawSync(packed, { maxOutputLength: Math.max(1, entry.size) });
    } catch (err) {
      throw new ZipError(`${label} does not inflate: ${err.message}`);
    }
  } else {
    throw new ZipError(`${label} uses compression method ${entry.method}, which is not supported`);
  }
  if (data.length !== entry.size) throw new ZipError(`${label} is not the size its header gives`);
  if (zlib.crc32(data) >>> 0 !== entry.crc) throw new ZipError(`${label} fails its checksum`);
  return data;
}

/**
 * The files in a zip archive held in `buf` whose names pass `keep`, as `[{ name, data }]` in
 * name order. Directory entries are left out. Throws a ZipError if the archive, or any kept
 * entry, cannot be read.
 */
export function readZip(buf, keep = () => true) {
  return centralDirectory(buf)
    .filter((entry) => !entry.name.endsWith('/') && keep(entry.name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((entry) => ({ name: entry.name, data: unpack(buf, entry) }));
}
