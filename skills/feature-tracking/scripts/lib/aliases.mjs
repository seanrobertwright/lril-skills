/**
 * Aliases: the names a feature and its events had before, declared in the plan with `formerly`.
 *
 * - A feature's `formerly` lists every past id of the feature (a flat list, not a chain). A
 *   record named `<old id>.<event>` is read as `<feature>.<event>`.
 * - An event's `formerly` lists past names of that event: a short name (`done`), read within the
 *   event's own feature and any of its past ids, or a full name (`tags.added`) that maps that one
 *   name only.
 *
 * A name resolves in this order: a full-name event alias; otherwise the feature part through the
 * feature aliases, then the event part through the short event aliases of the resulting feature.
 * Retired features keep their events, so their names stay known.
 */

/** The feature and event parts of a full event name, split at its first dot, or null. */
function split(name) {
  const dot = name.indexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  return { feature: name.slice(0, dot), event: name.slice(dot + 1) };
}

/**
 * Build the name resolver for checked `features`, each `{ id, events, formerly, eventFormerly }`
 * where `formerly` lists former feature ids and `eventFormerly` maps an event id to its former
 * names. Each conflict is pushed onto `problems`: an id or name that is both live and an alias,
 * or an alias claimed by two entries. A full former event name whose feature part is another
 * feature's former id counts as claimed by both, since that feature's alias already covers it.
 * Returns `{ resolve, isKnown, resolveFeature }`.
 */
export function buildNames(features, problems) {
  const live = new Map(features.map((f) => [f.id, new Set(f.events)]));

  const featureAlias = new Map();
  for (const f of features) {
    for (const old of f.formerly) {
      if (live.has(old)) problems.push(`${old} is both a live feature and a former id of ${f.id}`);
      else if (featureAlias.has(old) && featureAlias.get(old) !== f.id) {
        problems.push(`former id ${old} is claimed by both ${featureAlias.get(old)} and ${f.id}`);
      } else featureAlias.set(old, f.id);
    }
  }

  const eventAlias = new Map();
  for (const f of features) {
    for (const [event, names] of f.eventFormerly) {
      const target = `${f.id}.${event}`;
      for (const old of names) {
        const full = old.includes('.') ? old : `${f.id}.${old}`;
        const parts = split(full);
        if (parts === null) continue; // an invalid feature id, already reported
        if (live.get(parts.feature)?.has(parts.event)) {
          problems.push(`${full} is both a live event and a former name of ${target}`);
        } else if (eventAlias.has(full) && eventAlias.get(full) !== target) {
          problems.push(`former name ${full} is claimed by both ${eventAlias.get(full)} and ${target}`);
        } else eventAlias.set(full, target);
      }
    }
  }

  for (const [full, target] of eventAlias) {
    const old = split(full).feature;
    const owner = featureAlias.get(old);
    if (owner !== undefined && owner !== split(target).feature) {
      problems.push(`former name ${full} is claimed by both ${target} and ${owner}, which lists ${old} as a former id`);
    }
  }

  /** The current full name for the record name `name`; unchanged when no alias applies. */
  function resolve(name) {
    if (eventAlias.has(name)) return eventAlias.get(name);
    const parts = split(name);
    if (parts === null) return name;
    const candidate = `${featureAlias.get(parts.feature) ?? parts.feature}.${parts.event}`;
    return eventAlias.get(candidate) ?? candidate;
  }

  /** True when `name`, after aliases, is an event the plan declares (retired features included). */
  function isKnown(name) {
    const parts = split(resolve(name));
    return parts !== null && live.get(parts.feature)?.has(parts.event) === true;
  }

  /** The current feature id for the feature id `id` through the feature aliases; unchanged when none applies. */
  function resolveFeature(id) {
    return featureAlias.get(id) ?? id;
  }

  return { resolve, isKnown, resolveFeature };
}

/**
 * Rewrite each record's `name`, `feature` and `event` through `plan.resolve`. A record whose name
 * changes keeps its old one as `formerName`; its props are left as sent.
 */
export function applyAliases(records, plan) {
  return records.map((r) => {
    const name = plan.resolve(r.name);
    if (name === r.name) return r;
    const parts = split(name);
    return { ...r, name, feature: parts.feature, event: parts.event, formerName: r.name };
  });
}
