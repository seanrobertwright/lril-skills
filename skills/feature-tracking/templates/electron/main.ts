// feature-tracking template: electron/main.ts v1
/**
 * Main-process wiring. Call `setupTrackingMain({ app, ipcMain, isTrustedSender })` once, early in
 * the main process, passing Electron's own `app` and `ipcMain`. It starts the run's session, opens
 * the run's writer in `app.getPath('logs')`, keeps the install id in
 * `<userData>/feature-tracking/install-id`, answers the preload bridge over IPC, and closes the
 * writer on `will-quit`.
 *
 * Renderers get two IPC channels only: `session` and `append`. Every message on them must come
 * from a sender `isTrustedSender` accepts; any other is refused (and, for `append`, reported to
 * `onError`). Every record is parsed as a v1 record and must carry this run's install and run ids;
 * anything else is refused and reported. Undeclared event names are kept.
 *
 * `finished`, `markSent` and `export` are not on IPC. The export menu item and any later uploader
 * run in the main process and call the returned `writer` directly.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { release } from 'node:os';
import { dirname, join } from 'node:path';

import { parseRecord, startSession } from '../core/track.ts';
import type { InstallIdStore, Session } from '../core/track.ts';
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

/** The parts of an Electron IPC event this module reads. */
export interface IpcEvent {
  readonly senderFrame?: { readonly url: string } | null;
}

/** The parts of Electron's `ipcMain` this module uses. */
export interface MainIpc {
  handle(channel: string, listener: (event: IpcEvent, ...args: any[]) => unknown): void;
  on(channel: string, listener: (event: IpcEvent, ...args: any[]) => void): unknown;
}

export interface TrackingMainOptions {
  app: MainApp;
  ipcMain: MainIpc;
  /**
   * Whether an IPC message comes from one of the app's own pages, for example by checking
   * `event.senderFrame.url` against the app's origin. Required. A check that throws counts as
   * untrusted.
   */
  isTrustedSender: (event: IpcEvent) => boolean;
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
  if (typeof options.isTrustedSender !== 'function') {
    throw new TypeError('feature-tracking: setupTrackingMain needs an isTrustedSender function');
  }
  const checkSender = (event: IpcEvent): void => {
    let trusted = false;
    try {
      trusted = options.isTrustedSender(event) === true;
    } catch {
      trusted = false;
    }
    if (!trusted) throw new Error('feature-tracking: refused a message from an untrusted sender');
  };

  const ids = startSession({ store: fileStore(join(app.getPath('userData'), 'feature-tracking', 'install-id')) });
  const session: Session = {
    ...ids,
    app: app.getVersion(),
    os: options.os ?? describeOs(),
    runtime: 'electron',
    dev: !app.isPackaged,
  };
  const writer = createRunWriter({ dir: app.getPath('logs'), run: session.run, startedAt: now(), maxBytes: options.maxBytes });

  ipcMain.handle(CHANNELS.session, (event) => {
    checkSender(event);
    return session;
  });
  ipcMain.on(CHANNELS.append, (event, value: unknown) => {
    try {
      checkSender(event);
      const record = parseRecord(value);
      if (record.install !== session.install || record.run !== session.run) {
        throw new Error('feature-tracking: record is not from this run');
      }
      writer.append(record);
    } catch (error) {
      onError(error);
    }
  });
  app.on('will-quit', () => writer.close());

  return { session, writer };
}
