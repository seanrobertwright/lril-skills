// feature-tracking template: electron/preload.ts v1
/**
 * Preload wiring. In the preload script, call
 * `exposeTracking({ contextBridge, ipcRenderer })` with Electron's own objects. It exposes
 * `window.featureTracking`, the bridge the renderer's tracker writes through. The renderer gets
 * no other access to IPC.
 */

import type { Batch, LogRecord, Session } from '../core/track.ts';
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
  finished(): Promise<Batch[]>;
  markSent(batch: Batch): Promise<void>;
  export(): Promise<Uint8Array>;
}

export function exposeTracking(options: { contextBridge: ContextBridge; ipcRenderer: RendererIpc }): void {
  const { ipcRenderer } = options;
  const bridge: TrackingBridge = {
    session: () => ipcRenderer.invoke(CHANNELS.session),
    append: (record) => ipcRenderer.send(CHANNELS.append, record),
    finished: () => ipcRenderer.invoke(CHANNELS.finished),
    markSent: (batch) => ipcRenderer.invoke(CHANNELS.markSent, batch),
    export: () => ipcRenderer.invoke(CHANNELS.export),
  };
  options.contextBridge.exposeInMainWorld(BRIDGE_KEY, bridge);
}
