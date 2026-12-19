import type { Plan } from '../../templates/core/track.ts';

/** A small tracking plan for the type fixture: one live feature, one retired, and `app`. */
export const plan = {
  app: {
    description: 'App-wide events',
    added: '0.1.0',
    events: {
      opened: {},
    },
  },
  export: {
    description: 'Export the current document to a file',
    added: '0.4.0',
    success: { expect: 'regular', use: ['finished'], start: 'started', finish: 'finished' },
    events: {
      started: { props: { format: ['pdf', 'csv'] } },
      finished: { formerly: ['done'], props: { format: ['pdf', 'csv'], ms: 'number', ok: 'boolean', note: 'string' } },
    },
  },
  print: {
    description: 'Print the document',
    added: '0.2.0',
    retired: '0.9.0',
    events: {
      printed: {},
    },
  },
} as const satisfies Plan;
