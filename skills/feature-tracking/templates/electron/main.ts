// feature-tracking template: electron/main.ts v1
/**
 * Main-process wiring. Call `setupTrackingMain({ app, ipcMain })` once, early in the main
 * process, passing Electron's own `app` and `ipcMain`. It starts the run's session, opens the
 * run's writer in `app.getPath('logs')`, keeps the install id in
 * `<userData>/feature-tracking/install-id`, answers the preload bridge over IPC, and closes the
 * writer on `will-quit`.
 *
 * Every record that arrives over IPC is parsed as a v1 record and must carry this run's install
 * and run ids; anything else is refused and passed to `onError`. Undeclared event names are kept.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { release } from 'node:os';
import { dirname, join } from 'node:path';

import { parseRecord, startSession } from '../core/track.ts';
import type { Batch, InstallIdStore, Session } from '../core/track.ts';
import { CHANNELS } from './channels.ts';
import { createRunWriter } from './writer.ts';
import type { RunWriter } from './writer.ts';

/** The parts of Electron's `app` this module uses. */
export interface MainApp {
  getPath(name: 'logs' | 'userData'): string;
  getVersion(): string;
  readonly isPackaged: boolean;
  on(event: 'will-quit', listener: () => void): unknown;
}

/** The parts of Electron's `ipcMain` this module uses. */
export interface MainIpc {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
  on(channel: string, listener: (event: unknown, ...args: any[]) => void): unknown;
}

export interface TrackingMainOptions {
  app: MainApp;
  ipcMain: MainIpc;
  /** The `os` value records carry. Defaults to the platform name and OS release. */
  os?: string;
  /** Epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
  /** The size cap of one run-file part, in bytes. */
  maxBytes?: number;
  onError?: (error: unknown) => void;
}

const PLATFORM_NAMES: { readonly [platform: string]: string } = { win32: 'windows', darwin: 'macos', linux: 'linux' };

function describeOs(): string {
  return `${PLATFORM_NAMES[process.platform] ?? process.platform} ${release()}`;
}

function fileStore(path: string): InstallIdStore {
  return {
    read: () => (existsSync(path) ? readFileSync(path, 'utf8').trim() : null),
    write: (id) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${id}\n`);
    },
  };
}

export function setupTrackingMain(options: TrackingMainOptions): { session: Session; writer: RunWriter } {
  const { app, ipcMain } = options;
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((error: unknown) => console.warn('feature-tracking:', error));

  const ids = startSession({ store: fileStore(join(app.getPath('userData'), 'feature-tracking', 'install-id')) });
  const session: Session = {
    ...ids,
    app: app.getVersion(),
    os: options.os ?? describeOs(),
    runtime: 'electron',
    dev: !app.isPackaged,
  };
  const writer = createRunWriter({ dir: app.getPath('logs'), run: session.run, startedAt: now(), maxBytes: options.maxBytes });

  ipcMain.handle(CHANNELS.session, () => session);
  ipcMain.on(CHANNELS.append, (_event, value: unknown) => {
    try {
      const record = parseRecord(value);
      if (record.install !== session.install || record.run !== session.run) {
        throw new Error('feature-tracking: record is not from this run');
      }
      writer.append(record);
    } catch (error) {
      onError(error);
    }
  });
  ipcMain.handle(CHANNELS.finished, () => writer.finished());
  ipcMain.handle(CHANNELS.markSent, (_event, batch: Batch) => writer.markSent(batch));
  ipcMain.handle(CHANNELS.export, () => writer.export());
  app.on('will-quit', () => writer.close());

  return { session, writer };
}
