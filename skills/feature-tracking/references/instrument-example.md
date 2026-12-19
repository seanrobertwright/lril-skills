# Worked example: instrumenting search

A walk through [`instrument`](../SKILL.md#instrument) on a feature that already exists. The app
is an Electron writing app at version `0.5.2` in its `package.json`. Setup has been run, the app
creates its renderer tracker with `startRendererTracking<typeof plan>(…)` and exports it as
`tracker`, and the plan already tracks `export`. The user asks: "add tracking to search".

The plan blocks and the instrumented code below are copied into the type fixture in
`template-tests/types/instrument-example/`, so `tsc` checks the `track()` calls against this
plan, and `npm test` checks the copies still match this page.

## 1. Read the plan and the feature's code

The plan before:

<!-- fixture: template-tests/types/instrument-example/plan-before.ts -->

```ts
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
```

No entry is for search and no entry lists `search` in a `formerly`, so this is a new entry, not a
rename. The search code before:

```ts
export function openSearch(): void {
  panel.show();
}

export async function runSearch(query: string, scope: 'document' | 'all'): Promise<Hit[]> {
  const hits = await index.find(query, scope);
  panel.showHits(hits);
  return hits;
}

export function openHit(hit: Hit): void {
  editor.reveal(hit);
}
```

## 2. Decide the entry

- **Id:** `search`. The menu calls it "Find"; that label may change, so it goes in the
  `description` and the id stays put.
- **`added`:** `0.6.0`, the next release, the first that will send search records. Not the
  version search first shipped in: people on `0.5.x` send other records but never a search one,
  so with an older `added` they would count as eligible people who never used it.
- **Events:** `opened` (the panel opens), `ran` (a search runs) and `hit-opened` (a result is
  opened). Each marks a moment the person chose to act.
- **Success:** a `regular` feature. Opening the panel and closing it again is not a use, so
  `use` is `['ran']`. A search that ends in an opened result is a finished one, so `start` is
  `ran` and `finish` is `hit-opened`: completion then measures how many searches end in an
  opened result, and a miss reads "People start it but don't finish."
- **Props:** `scope` is a fixed list, `hits` and `chars` are numbers. The query text is never
  sent: it is the person's own words. Its length is enough.

## 3. The plan after

<!-- fixture: template-tests/types/instrument-example/plan-after.ts -->

```ts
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
```

The `export` entry is unchanged.

## 4. The `track()` calls

Import the app's tracker where search lives, from wherever the app keeps it:

```ts
import { tracker } from '../feature-tracking/tracker.ts';
```

Then call it after each action has happened, not before:

<!-- fixture: template-tests/types/instrument-example/search.ts -->

```ts
export function openSearch(): void {
  panel.show();
  tracker.track('search.opened');
}

export async function runSearch(query: string, scope: 'document' | 'all'): Promise<Hit[]> {
  const hits = await index.find(query, scope);
  panel.showHits(hits);
  tracker.track('search.ran', { scope, hits: hits.length, chars: query.length });
  return hits;
}

export function openHit(hit: Hit): void {
  editor.reveal(hit);
  tracker.track('search.hit-opened', { rank: hit.rank });
}
```

Each call passes every prop its event declares, and nothing else. `opened` declares none, so it
takes none.

## 5. Check

Check the plan:

```sh
node <this skill's folder>/scripts/check-plan.mjs src/feature-tracking/plan.ts
```

```text
Plan OK: 2 features (2 live, 0 retired)
- export (added 0.4.0, regular): started, finished
- search (added 0.6.0, regular): opened, ran, hit-opened
```

Then run the app's type check. These calls compile; each of these fails, as the fixture proves:

- `tracker.track('search.ran', { scope: 'everywhere', hits: 1, chars: 3 })`: `everywhere` is not
  in the `scope` list
- `tracker.track('search.ran', { scope: 'all', hits: 1, chars: 3, query: 'invoice' })`: `query`
  is not a declared prop
- `tracker.track('search.opened-hit', { rank: 1 })`: no such event
