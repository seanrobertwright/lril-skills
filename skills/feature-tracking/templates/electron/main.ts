// feature-tracking template: electron/main.ts v2
/**
 * Main-process wiring. Call `setupTrackingMain({ app, ipcMain, isTrustedSender })` once, early in
 * the main process, passing Electron's own `app` and `ipcMain`. It starts the run's session, opens
 * the run's writer in `app.getPath('logs')`, keeps the install id in
 * `<userData>/feature-tracking/install-id`, opens the persisted tracking setting (see
 * `setting.ts`), answers the preload bridge over IPC, and closes the writer on `will-quit`.
 *
 * The setting is the off switch for every window: while it is off, `append` drops each record
 * from a trusted sender before parsing it, whatever the window's own `enabled` says, so nothing
 * is written. Main-process trackers pass `enabled: setting.enabled` to `createTracker`.
 *
 * Renderers get two IPC channels only: `session` and `append`. Every message on them must come
 * from a sender `isTrustedSender` accepts; any other is refused (and, for `append`, reported to
 * `onError`). Every record is parsed as a v1 record within `RECORD_LIMITS`; anything else,
 * including a declared event's record that is over a size limit, is refused and reported.
 * Undeclared event names are kept. The main process trusts only the record's `ts`, `name`,
 * `props` and `user`: it stamps `install`, `run`, `app`, `os`, `runtime` and `dev` from its own
 * session, and the writer stamps `seq`, so a renderer cannot pose as another run or mark its
 * records as a development build's.
 *
 * `finished`, `markSent` and `export` are not on IPC, and neither is the setting. The controls in
 * `controls.ts` (the tracking checkbox, "Export usage data" and "Reveal usage data") and any later
 * uploader run in the main process and use the returned `writer` and `setting` directly.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { release } from 'node:os';
import { dirname, join } from 'node:path';

import { parseRecord, startSession } from '../core/track.ts';
import type { InstallIdStore, Session } from '../core/track.ts';
import { CHANNELS } from './channels.ts';
import { openTrackingSetting } from './setting.ts';
import type { TrackingSetting } from './setting.ts';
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

/**
 * The origin of `url` as `scheme://host[:port]`, or null when it has none. Node's URL gives a
 * custom scheme such as `app://main` the opaque origin `null`, so for those the scheme and host
 * are used. A URL with no host (`file:`, `data:`, `about:blank`) has no origin.
 */
function originOf(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin !== 'null') return parsed.origin;
  return parsed.host ? `${parsed.protocol}//${parsed.host}` : null;
}

/**
 * Whether `origin` names an origin and nothing more: no user info, no path other than `/`, no
 * query and no hash (not even an empty `?` or `#`), so a narrower-looking argument such as
 * `http://localhost:5173/admin` is refused rather than silently widened to its whole origin.
 */
function isBareOrigin(origin: string): boolean {
  if (origin.includes('?') || origin.includes('#')) return false;
  const parsed = new URL(origin);
  return parsed.username === '' && parsed.password === '' && (parsed.pathname === '' || parsed.pathname === '/');
}

/**
 * An `isTrustedSender` check that accepts a message only when its frame's URL has exactly one of
 * `origins` as its origin, for example `trustOrigins('app://main', 'http://localhost:5173')`.
 * Origins are compared whole, by equality, never by prefix. Each argument must be an origin
 * only: one with a path other than `/`, a query, a hash or user info throws. Each needs a host:
 * `file:` pages have no origin to compare, so an app that loads `file:` pages should serve them
 * from a custom protocol instead, or write its own check.
 */
export function trustOrigins(...origins: string[]): (event: IpcEvent) => boolean {
  if (origins.length === 0) throw new TypeError('feature-tracking: trustOrigins needs at least one origin');
  const allowed = new Set<string>();
  for (const origin of origins) {
    const parsed = typeof origin === 'string' ? originOf(origin) : null;
    if (parsed === null) throw new TypeError(`feature-tracking: not an origin with a host: ${JSON.stringify(origin)}`);
    if (!isBareOrigin(origin)) {
      throw new TypeError(
        `feature-tracking: give an origin only, with no path, query, hash or user info: ${JSON.stringify(origin)}`,
      );
    }
    allowed.add(parsed);
  }
  return (event) => {
    const url = event?.senderFrame?.url;
    if (typeof url !== 'string') return false;
    const origin = originOf(url);
    return origin !== null && allowed.has(origin);
  };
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

export function setupTrackingMain(options: TrackingMainOptions): { session: Session; writer: RunWriter; setting: TrackingSetting } {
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

  const folder = join(app.getPath('userData'), 'feature-tracking');
  const setting = openTrackingSetting(folder);
  const ids = startSession({ store: fileStore(join(folder, 'install-id')) });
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
      if (!setting.enabled()) return;
      const record = parseRecord(value);
      writer.append({
        ...record,
        install: session.install,
        run: session.run,
        app: session.app,
        os: session.os,
        runtime: session.runtime,
        dev: session.dev,
      });
    } catch (error) {
      onError(error);
    }
  });
  app.on('will-quit', () => writer.close());

  return { session, writer, setting };
}
