/**
 * The report model: what the plan and the records say about each feature. The renderer and the
 * `--json` output read only this.
 *
 * - A person (the unit) is the record's `user` label when set, and its install otherwise.
 * - Records with `dev: true` are left out of every count except `inputs.devExcluded`.
 * - Active people are the units with any non-dev record.
 * - A feature's adopters are the active people with a record naming one of its declared events
 *   (`<feature>.<event>`). Its adoption is adopters out of all active people; `rate` is null when
 *   nobody is active.
 * - Unknown events are the names of non-dev records that are not a declared event of a plan
 *   feature, with how many records carry each, most first and then by name.
 */

import { isoTimestamp } from './dates.mjs';

/** The unit a record counts toward: its user label if set, else its install. */
export function unitOf(record) {
  return typeof record.user === 'string' && record.user.trim() !== '' ? `user:${record.user}` : `install:${record.install}`;
}

/** Names of `records` that no plan feature declares, as `[{ name, count }]`, most first. */
function unknownEvents(plan, records) {
  const declared = new Map(plan.features.map((f) => [f.id, new Set(f.events)]));
  const counts = new Map();
  for (const r of records) {
    if (declared.get(r.feature)?.has(r.event)) continue;
    counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function buildModel({ app, plan, inbox, folder, nowMs }) {
  const live = inbox.records.filter((r) => !r.dev);
  const active = new Set(live.map(unitOf));
  const installs = new Set(live.map((r) => r.install));

  let minMs = null;
  let maxMs = null;
  for (const r of live) {
    if (minMs === null || r.tsMs < minMs) minMs = r.tsMs;
    if (maxMs === null || r.tsMs > maxMs) maxMs = r.tsMs;
  }

  const features = plan.features.map((f) => {
    const events = new Set(f.events);
    const adopters = new Set(live.filter((r) => r.feature === f.id && events.has(r.event)).map(unitOf));
    const eligible = active.size;
    return {
      id: f.id,
      description: f.description,
      added: f.added,
      events: f.events,
      adoption: { adopters: adopters.size, eligible, rate: eligible === 0 ? null : adopters.size / eligible },
    };
  });

  return {
    app,
    generatedAt: isoTimestamp(nowMs),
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
    unknownEvents: unknownEvents(plan, live),
    people: { active: active.size, installs: installs.size },
    features,
  };
}
