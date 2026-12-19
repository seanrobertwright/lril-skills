/**
 * Bars, measure states and verdict rules.
 *
 * A rate measure's state compares its 90% Wilson interval with its bar: `meets` when the whole
 * interval is at or above the bar, `misses` when it is all below, and `borderline` when it
 * straddles the bar. Frequency is `borderline` within 25% either side of its bar. A measure with
 * no bar is `not-judged`, and one with nothing to divide by (no adopters, no starts) is `no-data`.
 * `met` is the point estimate against the bar, and is what the rules below test.
 *
 * Rules, in order:
 * 1. Not enough data: fewer than 5 eligible people, or under 14 days of exposure.
 * 2. Cut: adoption under half its bar and retention under its bar (no adopters counts as under).
 *    Leaning when the half-bar adoption check or the retention check is borderline.
 * 3. Keep: every judged measure met (its point estimate at or above its bar). Leaning when any judged measure is borderline.
 * 4. Improve: everything else, with a reason per missed measure. Leaning when every missed
 *    measure is borderline.
 */

import { wilson } from './stats.mjs';
import { count, withArticle } from './text.mjs';

export const TIERS = ['core', 'regular', 'occasional'];
export const DEFAULT_TIER = 'regular';

/** Default bars per tier. A null frequency bar means frequency is not judged. */
export const TIER_BARS = {
  core: { adoption: 0.7, retention: 0.6, frequency: 3 },
  regular: { adoption: 0.4, retention: 0.4, frequency: 1 },
  occasional: { adoption: 0.2, retention: 0.25, frequency: null },
};

export const COMPLETION_BAR = 0.7;
export const MIN_ELIGIBLE = 5;
export const MIN_EXPOSURE_DAYS = 14;
const FREQUENCY_MARGIN = 0.25;

/** Measure names in report order. */
export const MEASURES = ['adoption', 'retention', 'frequency', 'completion'];

export const REASONS = {
  keep: 'Every judged measure is at or above its bar.',
  cut: 'Under half its adoption bar, and under its retention bar.',
  tryButLeave: "People try it but don't come back.",
  hardToFind: 'People who find it keep using it, so it may be hard to find.',
  fewAndRare: 'Few people use it, and those who do rarely return.',
  noFinish: "People start it but don't finish.",
  lessOften: (tier) => `Used less often than ${withArticle(tier)} feature should be.`,
};

function straddles(interval, bar) {
  return interval.low < bar && interval.high >= bar;
}

/** `k` of `n` against `bar` (null when not judged): `{ rate, interval, bar, state, met }`. */
export function rateMeasure(k, n, bar) {
  const rate = n === 0 ? null : k / n;
  const interval = wilson(k, n);
  if (bar === null) return { rate, interval, bar, state: 'not-judged', met: null };
  if (n === 0) return { rate, interval, bar, state: 'no-data', met: null };
  let state = 'borderline';
  if (interval.low >= bar) state = 'meets';
  else if (interval.high < bar) state = 'misses';
  return { rate, interval, bar, state, met: rate >= bar };
}

/** A median uses-per-active-week `value` (null with no adopters) against `bar`. */
export function frequencyMeasure(value, bar) {
  if (bar === null) return { value, bar, state: 'not-judged', met: null };
  if (value === null) return { value, bar, state: 'no-data', met: null };
  let state = 'borderline';
  if (value > bar * (1 + FREQUENCY_MARGIN)) state = 'meets';
  else if (value < bar * (1 - FREQUENCY_MARGIN)) state = 'misses';
  return { value, bar, state, met: value >= bar };
}

/**
 * The verdict for one feature: `{ kind, leaning, reasons, borderline }`, where `kind` is
 * `not-enough-data`, `cut`, `keep` or `improve` and `borderline` names the measures the
 * leaning rests on.
 */
export function decideVerdict({ tier, eligible, exposureDays, measures }) {
  if (eligible < MIN_ELIGIBLE || exposureDays < MIN_EXPOSURE_DAYS) {
    const reasons = [];
    if (eligible < MIN_ELIGIBLE) {
      reasons.push(`Only ${count(eligible, 'eligible person', 'eligible people')}; at least ${MIN_ELIGIBLE} are needed.`);
    }
    if (exposureDays < MIN_EXPOSURE_DAYS) {
      reasons.push(`Only ${count(exposureDays, 'day')} of exposure; at least ${MIN_EXPOSURE_DAYS} are needed.`);
    }
    return { kind: 'not-enough-data', leaning: false, reasons, borderline: [] };
  }

  const { adoption, retention } = measures;
  const halfBar = adoption.bar / 2;
  if (adoption.rate < halfBar && (retention.state === 'no-data' || retention.rate < retention.bar)) {
    const borderline = [];
    if (straddles(adoption.interval, halfBar)) borderline.push('adoption');
    if (retention.state === 'borderline') borderline.push('retention');
    return { kind: 'cut', leaning: borderline.length > 0, reasons: [REASONS.cut], borderline };
  }

  const judged = MEASURES.filter((name) => measures[name].met !== null);
  const missed = judged.filter((name) => !measures[name].met);
  if (missed.length === 0) {
    const borderline = judged.filter((name) => measures[name].state === 'borderline');
    return { kind: 'keep', leaning: borderline.length > 0, reasons: [REASONS.keep], borderline };
  }

  const reasons = [];
  const adoptionMissed = missed.includes('adoption');
  const retentionMissed = missed.includes('retention');
  if (adoptionMissed && retentionMissed) reasons.push(REASONS.fewAndRare);
  else if (retentionMissed) reasons.push(REASONS.tryButLeave);
  else if (adoptionMissed) reasons.push(REASONS.hardToFind);
  if (missed.includes('completion')) reasons.push(REASONS.noFinish);
  if (missed.includes('frequency')) reasons.push(REASONS.lessOften(tier));
  const borderline = missed.filter((name) => measures[name].state === 'borderline');
  return { kind: 'improve', leaning: borderline.length === missed.length, reasons, borderline };
}
