/**
 * Helpers for the analyse tests: a temporary data home, run files and zip exports written into an
 * inbox, and the analyse script spawned as a process.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const SCRIPT = fileURLToPath(new URL('./analyse.mjs', import.meta.url));
export const FIXTURE_PLAN = fileURLToPath(new URL('./fixtures/plan.ts', import.meta.url));

/**
 * The `skip` option for suites that load a plan: false on a Node that strips TypeScript types,
 * and a reason otherwise, so those suites skip cleanly instead of failing on an older Node.
 */
export const SKIP_WITHOUT_STRIPPING = process.features?.typescript ? false : 'needs a Node.js with TypeScript type stripping';

/**
 * The variables a spawned Node needs to start, copied from this process. Nothing else is passed,
 * so `NODE_OPTIONS` or a real `FEATURE_TRACKING_HOME` in the shell never leaks into a case.
 */
export function startupEnv() {
  const env = {};
  const keep = ['PATH', 'Path', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA'];
  for (const key of keep) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/** Run `fn` with a fresh temporary folder, removed afterwards. */
export function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-tracking-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

let seq = 0;

/** A valid v1 record, with any field overridden. */
export function record(overrides = {}) {
  seq += 1;
  return {
    v: 1,
    ts: '2026-12-01T10:00:00.000Z',
    seq,
    name: 'export.started',
    props: {},
    install: 'install-a',
    run: 'run-1',
    app: '0.5.0',
    os: 'windows 11',
    runtime: 'tauri',
    dev: false,
    ...overrides,
  };
}

/** The default inbox for `app` under the data home `home`, created. */
export function inboxFor(home, app) {
  const dir = path.join(home, app, 'inbox');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Write a JSONL run file. Each entry is a record object or a raw line string. */
export function writeRunFile(dir, name, entries) {
  fs.mkdirSync(dir, { recursive: true });
  const lines = entries.map((e) => (typeof e === 'string' ? e : JSON.stringify(e)));
  fs.writeFileSync(path.join(dir, name), `${lines.join('\n')}\n`);
}

/** Spawn the analyse script with `args`, the data home `home` and extra Node flags. */
export function runAnalyse(args, { home, nodeFlags = [] } = {}) {
  const env = startupEnv();
  if (home !== undefined) env.FEATURE_TRACKING_HOME = home;
  const result = spawnSync(process.execPath, [...nodeFlags, SCRIPT, ...args], { env, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Split `--json` output into the report model (first line) and the chat summary (the rest). */
export function splitJsonOutput(stdout) {
  const newline = stdout.indexOf('\n');
  return { model: JSON.parse(stdout.slice(0, newline)), summary: stdout.slice(newline + 1) };
}

/** JSONL text for a list of records or raw line strings, one per line. */
export function jsonl(entries) {
  return `${entries.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n')}\n`;
}

/**
 * A zip archive as a Buffer, built with zlib. `entries` is `[{ name, content, method }]`, where
 * content is a string or Buffer and method is 8 (deflate, the default) or 0 (stored).
 */
export function zipBuffer(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, content, method = 8 } of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const packed = method === 8 ? zlib.deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Write a zip export at `file` holding `entries` (see zipBuffer). */
export function writeZip(file, entries) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, zipBuffer(entries));
}
