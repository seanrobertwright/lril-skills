// feature-tracking template: electron/writer.ts v3
/**
 * The Electron main-process writer: the only process that writes run files. It implements the
 * `Sink` interface, so the core can also write to it directly from the main process.
 *
 * - Each launch writes `events-<date>-<run id>.jsonl` in the log folder, where `<date>` is the
 *   UTC date the run started. At the size cap a new part starts: `events-<date>-<run id>.part2.jsonl`,
 *   then `.part3`, and so on. A record is never split across parts; a record larger than the cap
 *   gets a part of its own.
 * - The writer owns `seq`: it stamps every record with its own per-run count, starting at 1, and
 *   ignores the `seq` it was given. Any number of windows or trackers feeding one writer therefore
 *   produce unique (`install`, `run`, `seq`) keys.
 * - Each record is one write of one line to a file opened in append mode, so a crash costs at
 *   most the last half-written line.
 * - `currentFile()` is the part being written. Every other run file in the folder is finished.
 * - `markSent` moves a finished file into `sent/`. It looks the batch up by `id` among the files
 *   `finished()` lists and never uses the batch's `file` path, so it can move only a finished run
 *   file in the log folder. It never replaces a file already in `sent/`, even one that appears
 *   there while it works. Nothing is ever deleted.
 * - `export()` zips every run file, in the folder and in `sent/`, including the current one so far.
 *   Finished files are read, and every file deflated, on Node's thread pool (`zipFiles`), so a
 *   long history does not freeze the app's windows while it exports. The current part is read
 *   at once, so the export never holds half of a line being appended.
 * - Links are never followed: a symbolic link or junction named like a run file is not a run file
 *   (it is not listed, moved or exported), the current file is never written through a link, and
 *   a `sent` that is a link (or not a folder) is refused.
 */

import {
  closeSync,
  constants,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { join } from 'node:path';

import { utcDate } from '../core/clock.ts';
import type { Batch, LogRecord, Sink } from '../core/track.ts';
import { zipFiles } from './zip.ts';
import type { ZipEntry, ZipFile } from './zip.ts';

export const SENT_FOLDER = 'sent';
export const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const RUN_FILE_RE = /^events-\d{4}-\d{2}-\d{2}-[A-Za-z0-9][A-Za-z0-9_-]*(?:\.part\d+)?\.jsonl$/;

export interface RunWriterOptions {
  /** The per-user log folder, `app.getPath('logs')` in Electron. Created if missing. */
  dir: string;
  /** This launch's run id. Letters, digits, `-` and `_` only. */
  run: string;
  /** When the run started, in epoch milliseconds. Its UTC date goes into the file name. */
  startedAt: number;
  /** The size cap of one part, in bytes. Defaults to 4 MiB. */
  maxBytes?: number;
}

export interface RunWriter extends Sink {
  append(record: LogRecord): void;
  /** The full path of the part being written. It may not exist until the first record. */
  currentFile(): string;
  /** Closes the open part. A later `append` reopens it. */
  close(): void;
}

/** `lstat` of `path` (never following a link), or null when nothing is there. */
function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return null;
    throw error;
  }
}

/** The run files directly in `folder`, sorted: regular files only, never a link. */
function runFiles(folder: string): string[] {
  if (lstatOrNull(folder) === null) return [];
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => RUN_FILE_RE.test(entry.name) && entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

/** The `sent/` folder of `dir`, or null when missing; throws when it is a link or not a folder. */
function sentFolder(dir: string): string | null {
  const sent = join(dir, SENT_FOLDER);
  const stat = lstatOrNull(sent);
  if (stat === null) return null;
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`feature-tracking: ${sent} is a link or not a folder; refusing to use it`);
  }
  return sent;
}

const isTaken = (error: unknown) => (error as { code?: string }).code === 'EEXIST';

/**
 * Moves `from` to `to` without ever replacing what is at `to`: a hard link made at `to` (which
 * fails when anything, even a dangling link, is there) and then the old name removed, or, where
 * the file system has no hard links, an exclusive copy and then the old name removed (a copy that
 * fails part-way is removed by `copyFileSync`). Returns false, changing nothing, when something
 * was already at `to`. `link` stands in for `linkSync` in tests of a file system without hard
 * links; nothing else passes it.
 */
export function moveNoReplace(from: string, to: string, link: (from: string, to: string) => void = linkSync): boolean {
  try {
    link(from, to);
  } catch (error) {
    if (isTaken(error)) return false;
    try {
      copyFileSync(from, to, constants.COPYFILE_EXCL);
    } catch (copyError) {
      if (isTaken(copyError)) return false;
      throw copyError;
    }
  }
  unlinkSync(from);
  return true;
}

export function createRunWriter(options: RunWriterOptions): RunWriter {
  const { dir, run } = options;
  if (typeof run !== 'string' || !RUN_ID_RE.test(run)) {
    throw new TypeError(`feature-tracking: run id must be letters, digits, - or _: ${JSON.stringify(run)}`);
  }
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError(`feature-tracking: maxBytes must be a positive integer: ${maxBytes}`);
  }
  const stem = `events-${utcDate(options.startedAt)}-${run}`;
  let part = 1;
  let fd: number | null = null;
  let size = 0;
  let seq = 0;

  const fileName = () => (part === 1 ? `${stem}.jsonl` : `${stem}.part${part}.jsonl`);
  const currentFile = () => join(dir, fileName());

  function open(): number {
    if (fd === null) {
      mkdirSync(dir, { recursive: true });
      const path = currentFile();
      const stat = lstatOrNull(path);
      if (stat?.isSymbolicLink()) throw new Error(`feature-tracking: ${path} is a link; refusing to write through it`);
      size = stat === null ? 0 : stat.size;
      fd = openSync(path, 'a');
    }
    return fd;
  }

  function close(): void {
    if (fd !== null) closeSync(fd);
    fd = null;
  }

  function append(record: LogRecord): void {
    const line = Buffer.from(`${JSON.stringify({ ...record, seq: seq + 1 })}\n`, 'utf8');
    let target = open();
    if (size > 0 && size + line.length > maxBytes) {
      close();
      part += 1;
      target = open();
    }
    writeSync(target, line);
    seq += 1;
    size += line.length;
  }

  async function finished(): Promise<Batch[]> {
    const current = fileName();
    return runFiles(dir)
      .filter((name) => name !== current)
      .map((name) => ({ id: name, file: join(dir, name) }));
  }

  async function markSent(batch: Batch): Promise<void> {
    const id: unknown = batch?.id;
    const match = (await finished()).find((b) => b.id === id);
    if (!match) throw new Error(`feature-tracking: not a finished run file: ${JSON.stringify(id)}`);
    let sent = sentFolder(dir);
    if (sent === null) {
      sent = join(dir, SENT_FOLDER);
      mkdirSync(sent);
    }
    const target = join(sent, match.id);
    if (lstatOrNull(target) !== null || !moveNoReplace(match.file, target)) {
      throw new Error(`feature-tracking: ${match.id} is already in sent/`);
    }
  }

  async function exportZip(): Promise<Uint8Array> {
    // The current part is still being appended to, so it is read now, in one go, between appends;
    // an asynchronous read could end part-way through a line. It is at most about `maxBytes`. Every
    // other run file is finished and never changes, so it is read on the thread pool.
    const current = fileName();
    const files: (ZipFile | ZipEntry)[] = runFiles(dir).map((name) =>
      name === current ? { name, data: readFileSync(join(dir, name)) } : { name, path: join(dir, name) },
    );
    const sent = sentFolder(dir);
    if (sent !== null) {
      for (const name of runFiles(sent)) files.push({ name: `${SENT_FOLDER}/${name}`, path: join(sent, name) });
    }
    return zipFiles(files);
  }

  return { append, finished, markSent, export: exportZip, currentFile, close };
}
