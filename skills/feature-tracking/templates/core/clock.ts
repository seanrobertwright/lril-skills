// feature-tracking template: core/clock.ts v1
/**
 * The one date helper for the copied logger. Every timestamp the logger writes and every date in
 * a run file's name comes from here, always in UTC, so no process-local time zone leaks into the
 * log.
 */

function checkMs(ms: number): void {
  if (!Number.isFinite(ms)) throw new RangeError(`not a time in epoch milliseconds: ${ms}`);
}

/** `ms` as ISO 8601 UTC with milliseconds, for example `2026-12-18T14:03:22.418Z`. */
export function utcTimestamp(ms: number): string {
  checkMs(ms);
  return new Date(ms).toISOString();
}

/** The UTC calendar date of `ms` as `YYYY-MM-DD`. */
export function utcDate(ms: number): string {
  return utcTimestamp(ms).slice(0, 10);
}
