/**
 * Type fixture for `track()`. Each `@ts-expect-error` line must fail to compile; if one compiles,
 * tsc reports the unused directive and the check fails. The other calls must compile.
 */
import { createTracker } from '../../templates/core/track.ts';
import type { Sink } from '../../templates/core/track.ts';
import { plan } from './plan-fixture.ts';

declare const sink: Sink;

const tracker = createTracker<typeof plan>({
  sink,
  session: { install: 'i', run: 'r', app: '0.4.0', os: 'windows 11', runtime: 'electron', dev: false },
  enabled: () => true,
});

// Valid calls compile.
tracker.track('app.opened');
tracker.track('app.opened', {});
tracker.track('export.started', { format: 'pdf' });
tracker.track('export.finished', { format: 'csv', ms: 412, ok: true, note: 'x' });

// Undeclared events fail.
// @ts-expect-error: the feature is not in the plan
tracker.track('search.opened');
// @ts-expect-error: the event is not in the feature
tracker.track('export.cancelled', { format: 'pdf' });
// @ts-expect-error: a past event name in `formerly` is not callable
tracker.track('export.done', { format: 'pdf', ms: 1, ok: true, note: 'x' });

// Wrong props fail.
// @ts-expect-error: a value outside the fixed list
tracker.track('export.started', { format: 'docx' });
// @ts-expect-error: a string where a number is declared
tracker.track('export.finished', { format: 'pdf', ms: '412', ok: true, note: 'x' });
// @ts-expect-error: a declared prop is missing
tracker.track('export.finished', { format: 'pdf', ok: true, note: 'x' });
// @ts-expect-error: props are missing entirely
tracker.track('export.started');
// @ts-expect-error: a prop the event does not declare
tracker.track('export.started', { format: 'pdf', extra: 1 });
// @ts-expect-error: an event with no props takes none
tracker.track('app.opened', { why: 'x' });

// Retired features fail.
// @ts-expect-error: `print` is retired
tracker.track('print.printed');
