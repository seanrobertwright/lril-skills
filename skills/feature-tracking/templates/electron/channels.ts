// feature-tracking template: electron/channels.ts v1
/** The IPC channel names shared by the main process and the preload script. */
export const CHANNELS = {
  session: 'feature-tracking:session',
  append: 'feature-tracking:append',
  finished: 'feature-tracking:finished',
  markSent: 'feature-tracking:mark-sent',
  export: 'feature-tracking:export',
} as const;

/** The key the preload script exposes the bridge under, as `window.featureTracking`. */
export const BRIDGE_KEY = 'featureTracking';
