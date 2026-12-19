// feature-tracking template: electron/writer.ts v1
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
 *   file in the log folder. Nothing is ever deleted.
 * - `export()` zips every run file, in the folder and in `sent/`, including the current one so far.
 */

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';

import { utcDate } from '../core/clock.ts';
import type { Batch, LogRecord, Sink } from '../core/track.ts';
import { zip } from './zip.ts';
import type { ZipEntry } from './zip.ts';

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

function runFiles(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => RUN_FILE_RE.test(name) && statSync(join(folder, name)).isFile())
    .sort();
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
      size = existsSync(path) ? statSync(path).size : 0;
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
    const sent = join(dir, SENT_FOLDER);
    mkdirSync(sent, { recursive: true });
    const target = join(sent, match.id);
    if (existsSync(target)) throw new Error(`feature-tracking: ${match.id} is already in sent/`);
    renameSync(match.file, target);
  }

  async function exportZip(): Promise<Uint8Array> {
    const entries: ZipEntry[] = [];
    for (const name of runFiles(dir)) entries.push({ name, data: readFileSync(join(dir, name)) });
    const sent = join(dir, SENT_FOLDER);
    for (const name of runFiles(sent)) entries.push({ name: `${SENT_FOLDER}/${name}`, data: readFileSync(join(sent, name)) });
    return zip(entries);
  }

  return { append, finished, markSent, export: exportZip, currentFile, close };
}
