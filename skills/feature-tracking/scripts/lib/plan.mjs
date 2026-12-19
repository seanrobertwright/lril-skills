/**
 * The tracking plan: a TypeScript module exporting `plan`, an object of features. It is loaded
 * with Node's built-in type stripping and checked before any record is read.
 *
 * This checks the basics: each feature has a non-empty description, an `added` version like
 * `1.2.3`, and at least one event, and no feature or event id contains a dot (an event's full
 * name is `<feature>.<event>`).
 */

import { pathToFileURL } from 'node:url';

import { InputError } from './args.mjs';

/** The Node versions where type stripping is on by default. */
export const TYPE_STRIPPING_NODE = 'Node.js 22.18 or newer (23.6 or newer on the 23 line)';

/** Throw an InputError unless this Node strips TypeScript types, which loading the plan needs. */
export function requireTypeStripping(features = process.features, version = process.version) {
  if (!features?.typescript) {
    throw new InputError(
      `feature-tracking analyse needs ${TYPE_STRIPPING_NODE} with TypeScript type stripping on, ` +
        `to load the tracking plan. This is Node.js ${version}.`,
    );
  }
}

const VERSION_RE = /^\d+\.\d+\.\d+$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function planError(file, problems) {
  return new InputError(`tracking plan ${file} is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
}

/**
 * Check a plan object. Returns `{ features: [{ id, description, added, events }] }` in plan
 * order, where `events` lists the event ids; or throws an InputError naming every problem.
 */
export function validatePlan(raw, file) {
  if (!isPlainObject(raw)) throw planError(file, ['`plan` must be an object of features']);
  const ids = Object.keys(raw);
  if (ids.length === 0) throw planError(file, ['the plan declares no features']);
  const problems = [];
  const features = [];
  for (const id of ids) {
    const entry = raw[id];
    if (id === '') problems.push('a feature id must not be empty');
    if (id.includes('.')) problems.push(`${id}: feature id must not contain "."`);
    if (!isPlainObject(entry)) {
      problems.push(`${id}: must be an object`);
      continue;
    }
    const { description, added, events } = entry;
    if (typeof description !== 'string' || description.trim() === '') {
      problems.push(`${id}: description must be a non-empty string`);
    }
    if (typeof added !== 'string' || !VERSION_RE.test(added)) {
      problems.push(`${id}: added must be a version like 1.2.3`);
    }
    const eventIds = isPlainObject(events) ? Object.keys(events) : [];
    if (eventIds.length === 0) problems.push(`${id}: events must declare at least one event`);
    for (const eventId of eventIds) {
      if (eventId === '') problems.push(`${id}: an event id must not be empty`);
      if (eventId.includes('.')) problems.push(`${id}: event id "${eventId}" must not contain "."`);
      if (!isPlainObject(events[eventId])) problems.push(`${id}: event "${eventId}" must be an object`);
    }
    features.push({ id, description, added, events: eventIds });
  }
  if (problems.length > 0) throw planError(file, problems);
  return { features };
}

/** Load and check the plan module at the absolute path `file`. */
export async function loadPlan(file) {
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (err) {
    throw planError(file, [`the module could not be loaded: ${err.message}`]);
  }
  if (!Object.hasOwn(mod, 'plan')) throw planError(file, ['the module must export `plan`']);
  return validatePlan(mod.plan, file);
}
