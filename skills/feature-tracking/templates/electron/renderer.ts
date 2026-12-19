// feature-tracking template: electron/renderer.ts v1
/**
 * Renderer wiring. `await startRendererTracking<typeof plan>({ enabled })` asks the main process
 * for this run's session and returns a tracker whose `Sink` sends each record over IPC to the
 * main-process writer.
 *
 * Start one tracker per run. Two windows that each start one would both count `seq` from 1 in
 * the same run.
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

/** A `Sink` that hands everything to the main-process writer through the preload bridge. */
export function createIpcSink(bridge: TrackingBridge): Sink {
  return {
    append: (record) => bridge.append(record),
    finished: () => bridge.finished(),
    markSent: (batch) => bridge.markSent(batch),
    export: () => bridge.export(),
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
