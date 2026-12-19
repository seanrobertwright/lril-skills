// feature-tracking template: electron/channels.ts v1
/**
 * The IPC channel names shared by the main process and the preload script. Renderers get these
 * two only; `finished`, `markSent` and `export` stay in the main process.
 */
export const CHANNELS = {
  session: 'feature-tracking:session',
  append: 'feature-tracking:append',
} as const;

/** The key the preload script exposes the bridge under, as `window.featureTracking`. */
export const BRIDGE_KEY = 'featureTracking';
