// The plan after instrumenting `search`, copied from references/instrument-example.md.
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
  search: {
    description: 'Find text in the open document or across every document',
    added: '0.6.0',
    success: { expect: 'regular', use: ['ran'], start: 'ran', finish: 'hit-opened' },
    events: {
      opened: {},
      ran: { props: { scope: ['document', 'all'], hits: 'number', chars: 'number' } },
      'hit-opened': { props: { rank: 'number' } },
    },
  },
} as const;
