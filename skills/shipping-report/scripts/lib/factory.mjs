/**
 * The Software Factory matcher for past runs. `config.factory` (see config.mjs) holds name globs:
 * `workflows` checked against an Archon run's workflow name, `packs` against its pack name. A run
 * either list matches is a factory run. `*` matches any run of characters and everything else
 * matches itself, case-sensitively, as in the stamp hook (stamp-hook.mjs inFactory), which applies
 * the same matcher to new commits. The stamp hook keeps its own copy because it is installed as a
 * standalone file.
 */

/** True when `glob` matches the whole of `name`. */
function globMatches(glob, name) {
  const source = glob
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`).test(name);
}

const globsOf = (factory, key) => (factory && Object.hasOwn(factory, key) ? factory[key] : []);

/** True when the config sets at least one factory glob. */
export function factoryConfigured(config) {
  return ['workflows', 'packs'].some((key) => globsOf(config.factory, key).length > 0);
}

/** A predicate over Archon run records: true for a run the factory matcher matches. */
export function factoryMatcher(config) {
  const workflows = globsOf(config.factory, 'workflows');
  const packs = globsOf(config.factory, 'packs');
  return (run) =>
    (typeof run.workflow === 'string' && workflows.some((g) => globMatches(g, run.workflow))) ||
    (typeof run.pack === 'string' && packs.some((g) => globMatches(g, run.pack)));
}
