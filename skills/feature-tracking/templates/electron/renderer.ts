// feature-tracking template: electron/renderer.ts v1
/**
 * Renderer wiring. `await startRendererTracking<typeof plan>({ enabled })` asks the main process
 * for this run's session and returns a tracker whose `Sink` sends each record over IPC to the
 * main-process writer. Listing, moving and exporting run files happen in the main process, so the
 * renderer sink's `finished`, `markSent` and `export` reject.
 *
 * Every window may start its own tracker. The main-process writer stamps each record's `seq`
 * with its own per-run count, so records from several windows keep unique keys.
 */

import { createTracker } from '../core/track.ts';
import type { Plan, Sink, Tracker } from '../core/track.ts';
import { BRIDGE_KEY } from './channels.ts';
import type { TrackingBridge } from './preload.ts';

export interface RendererTrackingOptions {
  /** The off switch, checked on every call. */
  enabled: () => boolean;
  /** Defaults to `window.featureTracking`, exposed by the preload script. */
  bridge?: TrackingBridge;
  now?: () => number;
  onError?: (error: unknown) => void;
}

const mainOnly = (what: string) => (): Promise<never> =>
  Promise.reject(new Error(`feature-tracking: ${what} runs in the main process; use the writer from setupTrackingMain`));

/** A `Sink` that sends records to the main-process writer through the preload bridge. */
export function createIpcSink(bridge: TrackingBridge): Sink {
  return {
    append: (record) => bridge.append(record),
    finished: mainOnly('finished'),
    markSent: mainOnly('markSent'),
    export: mainOnly('export'),
  };
}

export async function startRendererTracking<P extends Plan = Plan>(options: RendererTrackingOptions): Promise<Tracker<P>> {
  const bridge = options.bridge ?? (globalThis as { [key: string]: unknown })[BRIDGE_KEY] as TrackingBridge | undefined;
  if (!bridge) {
    throw new Error(`feature-tracking: window.${BRIDGE_KEY} is missing; call exposeTracking() in the preload script`);
  }
  const session = await bridge.session();
  return createTracker<P>({
    sink: createIpcSink(bridge),
    session,
    enabled: options.enabled,
    now: options.now,
    onError: options.onError,
  });
}
