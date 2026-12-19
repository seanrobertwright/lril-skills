// A fixture tracking plan for the verdict tests. verdicts.test.mjs writes invented counts against
// it that give one feature per verdict: a firm keep, a leaning keep, each improve reason, a leaning
// cut and not enough data.

export const plan = {
  search: {
    description: 'Search across every open document',
    added: '0.2.0',
    success: { expect: 'core' },
    events: { run: {} },
  },
  export: {
    description: 'Export the current document to a file',
    added: '0.4.0',
    success: { expect: 'regular', use: ['started'], start: 'started', finish: 'finished' },
    events: { started: {}, finished: {} },
  },
  tags: {
    description: 'Tag a document',
    added: '0.3.0',
    success: { expect: 'core' },
    events: { added: {} },
  },
  templates: {
    description: 'Start a document from a template',
    added: '0.3.0',
    events: { applied: {} },
  },
  focus: {
    description: 'Hide everything but the current paragraph',
    added: '0.3.0',
    success: { expect: 'regular' },
    events: { entered: {} },
  },
  'share-link': {
    description: 'Copy a link to the current document',
    added: '0.6.0',
    events: { copied: {} },
  },
  comments: {
    description: 'Comment on a paragraph',
    added: '0.3.0',
    events: { posted: {} },
  },
  import: {
    description: 'Import a document from another app',
    added: '0.3.0',
    success: { start: 'started', finish: 'finished' },
    events: { started: {}, finished: {} },
  },
  print: {
    description: 'Print the current document',
    added: '0.3.0',
    success: { expect: 'core' },
    events: { printed: {} },
  },
} as const;
