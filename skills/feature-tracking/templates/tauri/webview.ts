// feature-tracking template: tauri/webview.ts v1
/**
 * Webview wiring for a Tauri v2 app.
 *
 *     import { invoke } from '@tauri-apps/api/core';
 *     const tracker = await startWebviewTracking<typeof plan>({ invoke, enabled });
 *
 * asks the Rust core for this run's session and returns a tracker whose `Sink` sends each record
 * over Tauri IPC to the Rust writer (`tauri-rust/`, copied into `src-tauri/src/feature_tracking/`).
 * Listing, moving and exporting run files happen on the Rust side, so this sink's `finished`,
 * `markSent` and `export` reject.
 *
 * Every window may start its own tracker. The Rust side keeps only a record's `ts`, `name`,
 * `props` and `user`: it stamps `install`, `run`, `app`, `os`, `runtime` and `dev` from its own
 * session, and the writer stamps `seq` with its own per-run count, so records from several
 * windows keep unique keys.
 */

import { createTracker } from '../core/track.ts';
import type { Plan, Session, Sink, Tracker } from '../core/track.ts';

/** The two commands the Rust side registers. `finished`, `markSent` and `export` are not commands. */
export const COMMANDS = {
  session: 'feature_tracking_session',
  append: 'feature_tracking_append',
} as const;

/** Tauri's `invoke` from `@tauri-apps/api/core`, or anything with its shape. */
export type Invoke = (command: string, args?: { [key: string]: unknown }) => Promise<unknown>;

export interface WebviewTrackingOptions {
  /** Tauri's `invoke`, imported from `@tauri-apps/api/core`. */
  invoke: Invoke;
  /** The off switch, checked on every call. */
  enabled: () => boolean;
  now?: () => number;
  onError?: (error: unknown) => void;
}

const rustOnly = (what: string) => (): Promise<never> =>
  Promise.reject(new Error(`feature-tracking: ${what} runs on the Rust side; call it on the Tracking in src-tauri`));

/** A `Sink` that sends records to the Rust writer with the `feature_tracking_append` command. */
export function createInvokeSink(invoke: Invoke): Sink {
  return {
    append: async (record) => {
      await invoke(COMMANDS.append, { record });
    },
    finished: rustOnly('finished'),
    markSent: rustOnly('markSent'),
    export: rustOnly('export'),
  };
}

export async function startWebviewTracking<P extends Plan = Plan>(options: WebviewTrackingOptions): Promise<Tracker<P>> {
  const { invoke } = options;
  if (typeof invoke !== 'function') {
    throw new TypeError("feature-tracking: pass Tauri's invoke from '@tauri-apps/api/core'");
  }
  const session = (await invoke(COMMANDS.session)) as Session;
  return createTracker<P>({
    sink: createInvokeSink(invoke),
    session,
    enabled: options.enabled,
    now: options.now,
    onError: options.onError,
  });
}
