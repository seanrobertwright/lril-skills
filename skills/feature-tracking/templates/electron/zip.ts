// feature-tracking template: electron/zip.ts v3
/**
 * A small zip encoder for the usage-data export, built on Node's zlib so the app needs no
 * package. Entries are deflated. Entry names are UTF-8 and use `/` between folders. Every entry
 * carries the fixed DOS date 1980-01-01, because the records inside hold their own timestamps.
 * No zip64: an export of 4 GiB or more, or of 65535 files or more, throws. The fields stop one
 * short of their maximum (0xffff entries, 0xffffffff bytes), because a reader takes those values
 * to mean zip64, and the analyser refuses zip64. The Rust encoder (`tauri-rust/zip.rs`) has the
 * same limits.
 *
 * `zipFiles` builds the export from files on disk without blocking the main process: each file is
 * read and deflated on Node's thread pool, one at a time, and only its compressed bytes are kept.
 * `zip` does the same from bytes already in memory, synchronously.
 */

import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** A file to add to a zip: its name inside the archive and its path on disk. */
export interface ZipFile {
  name: string;
  path: string;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Node's native CRC-32 where it has one (Node 20.15 and 22.2 on), which is far faster. */
const nativeCrc32 = (zlib as { crc32?: (data: Uint8Array) => number }).crc32;

function crc32(data: Uint8Array): number {
  if (typeof nativeCrc32 === 'function') return nativeCrc32(data) >>> 0;
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const deflateRaw = promisify(zlib.deflateRaw);

const UTF8_FLAG = 0x0800;
const DEFLATE = 8;
const VERSION = 20;
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
/** The largest size or offset written: 0xffffffff itself would read as zip64. */
const LIMIT = 0xfffffffe;
/** The most entries written: 0xffff itself would read as zip64. */
export const MAX_ENTRIES = 0xfffe;

/** One entry, already compressed: what the archive needs of it. */
interface Packed {
  name: string;
  size: number;
  crc: number;
  compressed: Uint8Array;
}

function checkCount(count: number): void {
  if (count > MAX_ENTRIES) throw new RangeError(`zip: more than ${MAX_ENTRIES} entries`);
}

/** Lays out the archive: each entry's local header and data, then the central directory. */
function assemble(entries: readonly Packed[]): Uint8Array {
  checkCount(entries.length);
  const parts: Uint8Array[] = [];
  const central: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const { size, crc, compressed } = entry;
    if (size > LIMIT || compressed.length > LIMIT || offset > LIMIT) {
      throw new RangeError('zip: export larger than 4 GiB');
    }

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(VERSION, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(DEFLATE, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(VERSION, 4);
    header.writeUInt16LE(VERSION, 6);
    header.writeUInt16LE(UTF8_FLAG, 8);
    header.writeUInt16LE(DEFLATE, 10);
    header.writeUInt16LE(DOS_TIME, 12);
    header.writeUInt16LE(DOS_DATE, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(compressed.length, 20);
    header.writeUInt32LE(size, 24);
    header.writeUInt16LE(name.length, 28);
    // extra length, comment length, disk number, internal and external attributes stay 0
    header.writeUInt32LE(offset, 42);

    parts.push(local, name, compressed);
    central.push(header, name);
    offset += local.length + name.length + compressed.length;
  }

  const centralBytes = Buffer.concat(central);
  if (offset > LIMIT) throw new RangeError('zip: export larger than 4 GiB');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, centralBytes, end]));
}

/** A zip of `entries`, built synchronously from bytes in memory. */
export function zip(entries: readonly ZipEntry[]): Uint8Array {
  checkCount(entries.length);
  return assemble(
    entries.map((entry) => ({ name: entry.name, size: entry.data.length, crc: crc32(entry.data), compressed: zlib.deflateRawSync(entry.data) })),
  );
}

/**
 * A zip of `files`, each a file on disk or bytes already read, in order. Files on disk are read
 * and every entry is deflated one at a time on Node's thread pool, so the calling process stays
 * responsive. Only each entry's compressed bytes are held.
 */
export async function zipFiles(files: readonly (ZipFile | ZipEntry)[]): Promise<Uint8Array> {
  checkCount(files.length);
  const packed: Packed[] = [];
  for (const file of files) {
    const data = 'data' in file ? file.data : await readFile(file.path);
    packed.push({ name: file.name, size: data.length, crc: crc32(data), compressed: await deflateRaw(data) });
  }
  return assemble(packed);
}
