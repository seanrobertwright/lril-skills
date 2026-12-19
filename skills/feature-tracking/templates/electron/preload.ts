// feature-tracking template: electron/preload.ts v1
/**
 * Preload wiring. In the preload script, call
 * `exposeTracking({ contextBridge, ipcRenderer })` with Electron's own objects. It exposes
 * `window.featureTracking`, the bridge the renderer's tracker writes through. It offers the run's
 * session and `append` only: listing, moving and exporting run files stay in the main process.
 */

import type { LogRecord, Session } from '../core/track.ts';
import { BRIDGE_KEY, CHANNELS } from './channels.ts';

/** The parts of Electron's `ipcRenderer` this module uses. */
export interface RendererIpc {
  invoke(channel: string, ...args: unknown[]): Promise<any>;
  send(channel: string, ...args: unknown[]): void;
}

/** The parts of Electron's `contextBridge` this module uses. */
export interface ContextBridge {
  exposeInMainWorld(key: string, api: unknown): void;
}

/** What `window.featureTracking` offers the renderer. */
export interface TrackingBridge {
  session(): Promise<Session>;
  append(record: LogRecord): void;
}

export function exposeTracking(options: { contextBridge: ContextBridge; ipcRenderer: RendererIpc }): void {
  const { ipcRenderer } = options;
  const bridge: TrackingBridge = {
    session: () => ipcRenderer.invoke(CHANNELS.session),
    append: (record) => ipcRenderer.send(CHANNELS.append, record),
  };
  options.contextBridge.exposeInMainWorld(BRIDGE_KEY, bridge);
}
