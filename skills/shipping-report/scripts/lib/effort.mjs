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
 *
 * Leverage is merged PRs per hands-on hour, for each channel and in total. The hours are not
 * split by channel: past local sessions cannot say which PR they drove (writing the ticket for an
 * Archon run is hands-on time too), so each channel's PRs are set against all the hands-on hours.
 *
 * Cost comes only from Archon run metadata, so only the archon channel has tokens, and the factory
 * channel when a run matches the factory matcher (`isFactory`, see factory.mjs): factory runs'
 * tokens go to factory and the rest to archon. Every other channel's tokens are null (no record),
 * not zero, and so are factory's while no run matches. The all-channels tokens per merged PR is null
 * when any merged PR is in a channel with no token record, so unknown cost is never read as zero.
 * Every Archon run that started from the baseline to today, outside excluded repos, is charged
 * to the archon channel (or factory, when it matches) whatever its other workflow details or its
 * status, so cancelled and failed runs count as waste. A run with no readable start
 * time cannot be placed and is skipped. Tokens are input plus output; Archon's input total
 * already includes cache reads. Dollar figures are Archon's own per-run cost, an API-equivalent
 * figure, not real spend; the cost per merged archon PR leaves factory runs out.
 *
 * The wasted-run rate is cancelled plus failed runs over the runs that ended (completed,
 * cancelled or failed); a run still going has no outcome yet. Rates with nothing to divide by
 * are null. When Archon could not be read, every Archon figure is null.
 */

import { hoursBetween, parseTimestamp } from './dates.mjs';
import { inReportRange, runCounts } from './filters.mjs';
import { archonWorktreeRepo } from './archon.mjs';
import { CHANNELS } from './quality.mjs';

export const GAP_MINUTES = 30;

/** Hands-on hours and the number of joined sessions. */
function handsOn(sessions, config, todayDate) {
  const times = [];
  for (const s of sessions) {
    if (archonWorktreeRepo(s.cwd) !== null) continue;
    for (const t of s.timestamps ?? []) {
      const ms = parseTimestamp(t);
      if (inReportRange(ms, config, todayDate)) times.push(ms);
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

const ENDED = new Set(['completed', 'cancelled', 'failed']);
const WASTED = new Set(['cancelled', 'failed']);

const ratio = (n, d) => (d ? n / d : null);
const runTokens = (run) => (run.tokens ? run.tokens.input + run.tokens.output : 0);

/** The figures in `effort.archon` besides `available`; each is null when Archon could not be read. */
export const ARCHON_COST_KEYS = ['runs', 'wastedRuns', 'wastedRate', 'tokens', 'wastedTokens', 'costUsd', 'costPerPrUsd'];

/** Archon's run count, wasted-run rate, tokens and API-equivalent cost. */
function archonCost(runs, archonPrs, isFactory) {
  const ended = runs.filter((run) => ENDED.has(run.status));
  const wasted = ended.filter((run) => WASTED.has(run.status));
  const costUsd = runs.reduce((sum, run) => sum + (run.costUsd ?? 0), 0);
  const archonCostUsd = runs.filter((run) => !isFactory(run)).reduce((sum, run) => sum + (run.costUsd ?? 0), 0);
  return {
    available: true,
    runs: ended.length,
    wastedRuns: wasted.length,
    wastedRate: ratio(wasted.length, ended.length),
    tokens: runs.reduce((sum, run) => sum + runTokens(run), 0),
    wastedTokens: wasted.reduce((sum, run) => sum + runTokens(run), 0),
    costUsd,
    costPerPrUsd: ratio(archonCostUsd, archonPrs),
  };
}

const UNREAD = { available: false, ...Object.fromEntries(ARCHON_COST_KEYS.map((key) => [key, null])) };

/**
 * The effort section of the report model:
 *   { gapMinutes, handsOnHours, sessions,
 *     channels: [{ channel, merged, prsPerHandsOnHour, tokens, tokensPerPr }],   // every channel in CHANNELS
 *     total: { merged, prsPerHandsOnHour, tokens, tokensPerPr },
 *     archon: { available, runs, wastedRuns, wastedRate, tokens, wastedTokens, costUsd, costPerPrUsd } }
 */
export function effortOf({ prs, sessions, archonRuns, archonProblem, config, todayDate, isFactory = () => false }) {
  const hands = handsOn(sessions, config, todayDate);
  const merged = (channel) => prs.filter((pr) => pr.channel === channel).length;
  const counted = archonRuns.filter((run) => runCounts(run, config, todayDate));
  const archon = archonProblem === null ? archonCost(counted, merged('archon'), isFactory) : UNREAD;
  const factoryRuns = counted.filter(isFactory);
  const sumTokens = (runs) => runs.reduce((sum, run) => sum + runTokens(run), 0);
  const channelTokens = {
    archon: archon.available ? sumTokens(counted.filter((run) => !isFactory(run))) : null,
    factory: archon.available && factoryRuns.length ? sumTokens(factoryRuns) : null,
  };
  const channels = CHANNELS.map((channel) => {
    const n = merged(channel);
    const tokens = channelTokens[channel] ?? null;
    return {
      channel,
      merged: n,
      prsPerHandsOnHour: ratio(n, hands.handsOnHours),
      tokens,
      tokensPerPr: tokens === null ? null : ratio(tokens, n),
    };
  });
  return {
    gapMinutes: GAP_MINUTES,
    ...hands,
    channels,
    total: {
      merged: prs.length,
      prsPerHandsOnHour: ratio(prs.length, hands.handsOnHours),
      tokens: archon.tokens,
      tokensPerPr: channels.some((c) => c.merged > 0 && c.tokens === null) ? null : ratio(archon.tokens, prs.length),
    },
    archon,
  };
}
