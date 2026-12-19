/**
 * The instrumented search code from references/instrument-example.md, type-checked against the
 * plan after instrumenting. The declarations stand in for the app's own modules.
 */
import type { Tracker } from '../../../templates/core/track.ts';
import type { plan } from './plan-after.ts';

interface Hit {
  rank: number;
}
declare const tracker: Tracker<typeof plan>;
declare const panel: { show(): void; showHits(hits: Hit[]): void };
declare const index: { find(query: string, scope: 'document' | 'all'): Promise<Hit[]> };
declare const editor: { reveal(hit: Hit): void };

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

// Mistakes the example warns about fail to compile.
// @ts-expect-error: a scope outside the declared list
tracker.track('search.ran', { scope: 'everywhere', hits: 1, chars: 3 });
// @ts-expect-error: the query text is not a declared prop, and must never be sent
tracker.track('search.ran', { scope: 'all', hits: 1, chars: 3, query: 'invoice' });
// @ts-expect-error: the event is `hit-opened`, not `opened-hit`
tracker.track('search.opened-hit', { rank: 1 });
