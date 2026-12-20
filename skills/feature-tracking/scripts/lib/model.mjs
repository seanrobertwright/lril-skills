/**
 * The report model: what the plan and the records say about each feature. The renderer and the
 * `--json` output read only this.
 *
 * - A person (the unit) is a `user` label, trimmed, or an install. One install is one person: when
 *   any non-dev record read from an install, whatever its date, carries a label, every record from
 *   that install counts under a label, so records sent before `setUser`, or by a tracker that
 *   never set it, join the labelled ones.
 *   A labelled record keeps its own label; an unlabelled one takes its install's earliest label
 *   (by `ts`, then by label). An install with no labelled record counts as itself.
 * - Each record's name is first resolved through the plan's aliases (see `aliases.mjs`), whatever
 *   app version sent it, so every later step sees only current names.
 * - Records with `dev: true` are left out of every count except `inputs.devExcluded`.
 * - The window is the trailing `weeks` ISO weeks ending with the UTC day `untilMs`, `days` long
 *   (fewer than `weeks * 7` when `untilMs` is not a Sunday). Records outside it are counted in
 *   `window.recordsOutside` and left out of everything else, except a retired feature's measures
 *   and the choice of an install's label (below and above).
 * - Active people are the units with any record in the window.
 * - A unit is eligible for a live feature from its first record in the window on an app version
 *   at or above the feature's `added`, and for a retired feature from its first record before the
 *   window's end on a version from `added` up to, not including, `retired`. Only those qualifying
 *   records count toward the feature.
 * - Exposure is the whole days from a feature's first qualifying record to the last record in
 *   the window (for a retired feature, to its last qualifying record).
 * - Uses are qualifying records naming one of the feature's use events (`success.use`, or all of
 *   its events). Adopters are eligible units with a use.
 * - Adoption: adopters out of eligible units. Retention: adopters with uses in two or more ISO
 *   weeks, out of adopters. Frequency: the median, over adopters, of uses per ISO week in which
 *   the adopter has a qualifying record. Completion, when the plan names `success.start` and
 *   `success.finish`: finishes out of starts, with finishes capped at starts.
 * - A retired feature is measured the same way but over every record before the window's end,
 *   however old, so its numbers are lifetime totals and stay put after its records leave the
 *   window. It has no verdict and is listed in `retired` instead of `features`.
 * - Unknown events are the names of records in the window (dev records excluded) that are not a
 *   declared event of a plan feature (retired ones included), even through aliases, with how
 *   many records carry each, most first and then by name. The ingestion counts in `inputs` (files,
 *   records, duplicates, conflicts, skipped lines, newer-schema records, dev records) cover
 *   everything read, whatever its date.
 * - Each feature, retired ones included, carries its qualitative notes from `notes.md` (see
 *   `notes.mjs`) as `notes`: those dated in the window, or for a retired feature, like its numbers,
 *   every one before the window's end, and the model's `notes` says what was read and set aside and holds the
 *   app-level `## app` notes when the plan declares no `app` feature. Notes are
 *   attached after the measures and verdicts are decided and never feed into them.
 */

import { applyAliases } from './aliases.mjs';

import { DAY_MS, isoDay, isoTimestamp, isoWeekStart, trailingWeeks } from './dates.mjs';
import { matchNotes, noNotes, parseNotes } from './notes.mjs';
import { median } from './stats.mjs';
import { decideVerdict, frequencyMeasure, rateMeasure } from './verdict.mjs';
import { atLeast } from './versions.mjs';

/**
 * The unit resolver for `records`: a function from a record to the person it counts toward. See
 * the header for the rule; it looks at every record given, so pass all the records read.
 */
export function unitsOf(records) {
  const labelOf = new Map();
  for (const r of records) {
    const label = typeof r.user === 'string' ? r.user.trim() : '';
    if (label === '') continue;
    const best = labelOf.get(r.install);
    if (best === undefined || r.tsMs < best.tsMs || (r.tsMs === best.tsMs && label < best.label)) {
      labelOf.set(r.install, { label, tsMs: r.tsMs });
    }
  }
  return (record) => {
    const own = typeof record.user === 'string' ? record.user.trim() : '';
    if (own !== '') return `user:${own}`;
    const label = labelOf.get(record.install);
    return label === undefined ? `install:${record.install}` : `user:${label.label}`;
  };
}

/**
 * Names of `records` that the plan does not know, as `[{ name, count }]`, most first. A name is
 * known when it, or what its aliases resolve it to, is a declared event of any plan feature,
 * retired ones included. Each name is listed as the record sent it.
 */
function unknownEvents(plan, records) {
  const counts = new Map();
  for (const r of records) {
    const sent = r.formerName ?? r.name;
    if (plan.isKnown(sent)) continue;
    counts.set(sent, (counts.get(sent) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Per unit, per app version: the first and last records' times and the ISO weeks with records.
 * Returns `Map<unit, Map<version, { firstMs, lastMs, weeks: Set<weekStartMs> }>>`.
 */
function versionsByUnit(records, unitOf) {
  const units = new Map();
  for (const r of records) {
    const unit = unitOf(r);
    if (!units.has(unit)) units.set(unit, new Map());
    const versions = units.get(unit);
    const info = versions.get(r.app);
    if (info === undefined) versions.set(r.app, { firstMs: r.tsMs, lastMs: r.tsMs, weeks: new Set([isoWeekStart(r.tsMs)]) });
    else {
      if (r.tsMs < info.firstMs) info.firstMs = r.tsMs;
      if (r.tsMs > info.lastMs) info.lastMs = r.tsMs;
      info.weeks.add(isoWeekStart(r.tsMs));
    }
  }
  return units;
}

/** True when app `version` qualifies for feature `f`: at or above `added`, below any `retired`. */
function qualifies(version, f) {
  return atLeast(version, f.added) && (f.retired === null || !atLeast(version, f.retired));
}

/** The units eligible for feature `f`: `Map<unit, { firstMs, lastMs, activeWeeks }>`. */
function eligibleUnits(units, f) {
  const eligible = new Map();
  for (const [unit, versions] of units) {
    let firstMs = null;
    let lastMs = null;
    const activeWeeks = new Set();
    for (const [version, info] of versions) {
      if (!qualifies(version, f)) continue;
      if (firstMs === null || info.firstMs < firstMs) firstMs = info.firstMs;
      if (lastMs === null || info.lastMs > lastMs) lastMs = info.lastMs;
      for (const week of info.weeks) activeWeeks.add(week);
    }
    if (firstMs !== null) eligible.set(unit, { firstMs, lastMs, activeWeeks });
  }
  return eligible;
}

function featureModel(f, units, records, lastMs, unitOf) {
  const { tier, use, start, finish, bars } = f.success;
  const eligible = eligibleUnits(units, f);
  let firstMs = null;
  let lastQualifyingMs = null;
  for (const unit of eligible.values()) {
    if (firstMs === null || unit.firstMs < firstMs) firstMs = unit.firstMs;
    if (lastQualifyingMs === null || unit.lastMs > lastQualifyingMs) lastQualifyingMs = unit.lastMs;
  }
  // A retired feature's exposure ends at its last record from a version before `retired`.
  const endMs = f.retired === null ? lastMs : lastQualifyingMs;
  const exposureDays = firstMs === null ? 0 : Math.floor((endMs - firstMs) / DAY_MS);

  const useEvents = new Set(use);
  const perUnit = new Map();
  let starts = 0;
  let finishes = 0;
  for (const r of records) {
    if (!qualifies(r.app, f)) continue;
    if (start !== null && r.event === start) starts += 1;
    if (finish !== null && r.event === finish) finishes += 1;
    if (!useEvents.has(r.event)) continue;
    const unit = unitOf(r);
    if (!perUnit.has(unit)) perUnit.set(unit, { uses: 0, weeks: new Set() });
    const stats = perUnit.get(unit);
    stats.uses += 1;
    stats.weeks.add(isoWeekStart(r.tsMs));
  }

  const adopters = perUnit.size;
  let retained = 0;
  const perWeek = [];
  for (const [unit, stats] of perUnit) {
    if (stats.weeks.size >= 2) retained += 1;
    perWeek.push(stats.uses / eligible.get(unit).activeWeeks.size);
  }
  const completes = bars.completion !== null;
  const measures = {
    adoption: { adopters, eligible: eligible.size, ...rateMeasure(adopters, eligible.size, bars.adoption) },
    retention: { retained, adopters, ...rateMeasure(retained, adopters, bars.retention) },
    frequency: { adopters, ...frequencyMeasure(median(perWeek), bars.frequency) },
    completion: completes
      ? { finishes, starts, ...rateMeasure(Math.min(finishes, starts), starts, bars.completion) }
      : { finishes: null, starts: null, ...rateMeasure(0, 0, null) },
  };

  const shared = { id: f.id, description: f.description, added: f.added };
  if (f.retired !== null) {
    return { ...shared, retired: f.retired, events: f.events, tier, use, eligible: eligible.size, exposureDays, measures };
  }
  return {
    ...shared,
    events: f.events,
    tier,
    use,
    eligible: eligible.size,
    exposureDays,
    measures,
    verdict: decideVerdict({ tier, eligible: eligible.size, exposureDays, measures }),
  };
}

/** `records` grouped by feature id: `Map<feature, record[]>`, each in the order given. */
function groupByFeature(records) {
  const byFeature = new Map();
  for (const r of records) {
    if (!byFeature.has(r.feature)) byFeature.set(r.feature, []);
    byFeature.get(r.feature).push(r);
  }
  return byFeature;
}

/**
 * The report model. `notes` is `{ file, found, error, text }`: `file` is the notes path and the
 * rest is what `readNotes` returned for it. It defaults to no notes file.
 */
export function buildModel({ app, plan, inbox, folder, nowMs, weeks, untilMs, notes = { file: null, found: false, error: null, text: '' } }) {
  const live = applyAliases(inbox.records, plan).filter((r) => !r.dev);
  const { fromMs, toMs } = trailingWeeks(untilMs, weeks);

  const unitOf = unitsOf(live);

  const inWindow = [];
  const beforeEnd = [];
  let minMs = null;
  let maxMs = null;
  let lastInWindow = null;
  for (const r of live) {
    if (minMs === null || r.tsMs < minMs) minMs = r.tsMs;
    if (maxMs === null || r.tsMs > maxMs) maxMs = r.tsMs;
    if (r.tsMs >= toMs) continue;
    beforeEnd.push(r);
    if (r.tsMs < fromMs) continue;
    inWindow.push(r);
    if (lastInWindow === null || r.tsMs > lastInWindow) lastInWindow = r.tsMs;
  }

  const units = versionsByUnit(inWindow, unitOf);
  const byFeature = groupByFeature(inWindow);
  // Retired features are measured over every record before the window's end (see the header).
  const hasRetired = plan.features.some((f) => f.retired !== null);
  const allUnits = hasRetired ? versionsByUnit(beforeEnd, unitOf) : null;
  const allByFeature = hasRetired ? groupByFeature(beforeEnd) : null;
  const installs = new Set(inWindow.map((r) => r.install));
  const measured = plan.features.map((f) => {
    const declared = new Set(f.events);
    const retired = f.retired !== null;
    const records = ((retired ? allByFeature : byFeature).get(f.id) ?? []).filter((r) => declared.has(r.event));
    return featureModel(f, retired ? allUnits : units, records, lastInWindow ?? 0, unitOf);
  });
  const parsed = parseNotes(notes.text);
  const { byFeature: notesByFeature, app: appNotes, unmatched } = matchNotes(parsed, plan, { fromMs, toMs });
  const annotated = measured.map((f) => ({ ...f, notes: notesByFeature.get(f.id) ?? noNotes() }));
  const features = annotated.filter((f) => f.retired === undefined);
  const retired = annotated.filter((f) => f.retired !== undefined);

  return {
    app,
    generatedAt: isoTimestamp(nowMs),
    window: {
      weeks,
      from: isoDay(fromMs),
      to: isoDay(toMs - DAY_MS),
      days: (toMs - fromMs) / DAY_MS,
      recordsOutside: live.length - inWindow.length,
    },
    period: minMs === null ? null : { from: isoTimestamp(minMs), to: isoTimestamp(maxMs) },
    inputs: {
      folder,
      files: inbox.files,
      records: inbox.records.length,
      zips: inbox.zips,
      skippedLines: inbox.skippedLines,
      newerSchema: inbox.newerSchema,
      duplicates: inbox.duplicates,
      conflicts: inbox.conflicts,
      unreadable: inbox.unreadable,
      devExcluded: inbox.records.length - live.length,
    },
    unknownEvents: unknownEvents(plan, inWindow),
    notes: { file: notes.file, found: notes.found, error: notes.error, app: appNotes, unmatched, setAside: parsed.setAside },
    people: { active: units.size, installs: installs.size },
    features,
    retired,
  };
}
