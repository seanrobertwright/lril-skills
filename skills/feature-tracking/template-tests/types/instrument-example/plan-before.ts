// The plan before instrumenting, copied from references/instrument-example.md.
export const plan = {
  export: {
    description: 'Export the current document to a file',
    added: '0.4.0',
    success: { expect: 'regular', start: 'started', finish: 'finished' },
    events: {
      started: { props: { format: ['pdf', 'csv'] } },
      finished: { props: { format: ['pdf', 'csv'], ms: 'number' } },
    },
  },
} as const;
