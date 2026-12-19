// A fixture tracking plan for the analyse tests. Type annotations are here on purpose, so a
// test proves the script loads the plan through Node's type stripping.

type Tier = 'core' | 'regular' | 'occasional';

const tier: Tier = 'regular';

export const plan = {
  export: {
    description: 'Export the current document to a file',
    added: '0.4.0',
    success: { expect: tier },
    events: {
      started: { props: { format: ['pdf', 'csv'] } },
      finished: { props: { format: ['pdf', 'csv'], ms: 'number' } },
    },
  },
  search: {
    description: 'Search across every open document',
    added: '0.2.0',
    events: {
      run: { props: { hits: 'number' } },
    },
  },
  share: {
    description: 'Share a link to the current document',
    added: '0.5.0',
    events: {
      copied: {},
    },
  },
} as const;
