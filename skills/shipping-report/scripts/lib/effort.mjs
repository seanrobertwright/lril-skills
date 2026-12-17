/**
 * Effort and cost: how much of my attention and how many tokens the counted PRs took. Called by
 * the analyzer; reads no files and no clock.
 *
 * Hands-on hours come from the interactive timestamps of Claude Code sessions (see
 * transcripts.mjs readTranscriptActivity). Sessions in Archon worktree paths are left out,
 * because that is machine time, not mine. The timestamps of every other session are pooled, so
 * two sessions open at once count once, and joined into one session while the gap between one
 * timestamp and the next is under GAP_MINUTES. Each joined session counts from its first
 * timestamp to its last. Only timestamps whose date in the report's time zone falls from the
 * baseline to today are counted.
 */

import { dateInZone, hoursBetween, parseTimestamp } from './dates.mjs';
import { archonWorktreeRepo } from './archon.mjs';

export const GAP_MINUTES = 30;

/** Hands-on hours and the number of joined sessions. */
function handsOn(sessions, { baseline, timeZone }, todayDate) {
  const times = [];
  for (const s of sessions) {
    if (archonWorktreeRepo(s.cwd) !== null) continue;
    for (const t of s.timestamps ?? []) {
      const ms = parseTimestamp(t);
      if (ms === null) continue;
      const date = dateInZone(ms, timeZone);
      if (date >= baseline && date <= todayDate) times.push(ms);
    }
  }
  times.sort((a, b) => a - b);
  let hours = 0;
  let count = 0;
  let start = null;
  let last = null;
  for (const ms of times) {
    if (last !== null && ms - last < GAP_MINUTES * 60_000) {
      last = ms;
      continue;
    }
    if (start !== null) hours += hoursBetween(start, last);
    start = ms;
    last = ms;
    count += 1;
  }
  if (start !== null) hours += hoursBetween(start, last);
  return { handsOnHours: hours, sessions: count };
}

/** The effort section of the report model. */
export function effortOf({ sessions, config, todayDate }) {
  return { gapMinutes: GAP_MINUTES, ...handsOn(sessions, config, todayDate) };
}
