/**
 * The tracking plan: a TypeScript module exporting `plan`, an object of features. It is loaded
 * with Node's built-in type stripping and checked before any record is read.
 *
 * This checks each feature: a non-empty description, an `added` version like `1.2.3`, at least
 * one event, and no dot in a feature or event id (an event's full name is `<feature>.<event>`).
 * It also checks the optional `success` object and resolves each feature's bars:
 *
 * - `expect`: the tier, `core`, `regular` or `occasional` (default `regular`)
 * - `use`: the event ids that count as a use (default: all of the feature's events)
 * - `start` and `finish`: a pair of event ids; completion is measured only when both are given
 * - `adoption`, `retention`, `completion`: bar overrides, numbers above 0 and at most 1
 * - `frequency`: a bar override in uses per active week, a number above 0
 */

import { pathToFileURL } from 'node:url';

import { InputError } from './args.mjs';
import { COMPLETION_BAR, DEFAULT_TIER, TIERS, TIER_BARS } from './verdict.mjs';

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

const SUCCESS_KEYS = new Set(['expect', 'use', 'start', 'finish', 'adoption', 'retention', 'frequency', 'completion']);

function isRateBar(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1;
}

function shown(value) {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

/**
 * Check one feature's `success` against its declared `eventIds`, pushing each problem onto
 * `problems`. Returns `{ tier, use, start, finish, bars }`, where `bars` holds `adoption`,
 * `retention`, `frequency` and `completion`, each null when that measure is not judged.
 */
function checkSuccess(id, success, eventIds, problems) {
  const out = { tier: DEFAULT_TIER, use: eventIds, start: null, finish: null };
  const overrides = {};
  if (success !== undefined && !isPlainObject(success)) {
    problems.push(`${id}: success must be an object`);
  } else if (success !== undefined) {
    const declared = new Set(eventIds);
    for (const key of Object.keys(success)) {
      if (!SUCCESS_KEYS.has(key)) problems.push(`${id}: success has an unknown key ${shown(key)}`);
    }
    if (Object.hasOwn(success, 'expect')) {
      if (TIERS.includes(success.expect)) out.tier = success.expect;
      else problems.push(`${id}: success.expect must be core, regular or occasional, not ${shown(success.expect)}`);
    }
    if (Object.hasOwn(success, 'use')) {
      const { use } = success;
      if (!Array.isArray(use) || use.length === 0) {
        problems.push(`${id}: success.use must list at least one event`);
      } else {
        for (const name of use) {
          if (typeof name !== 'string' || !declared.has(name)) problems.push(`${id}: success.use names an undeclared event ${shown(name)}`);
        }
        out.use = [...new Set(use)];
      }
    }
    for (const key of ['start', 'finish']) {
      if (!Object.hasOwn(success, key)) continue;
      const name = success[key];
      if (typeof name !== 'string' || !declared.has(name)) problems.push(`${id}: success.${key} names an undeclared event ${shown(name)}`);
      else out[key] = name;
    }
    if (Object.hasOwn(success, 'start') !== Object.hasOwn(success, 'finish')) {
      problems.push(`${id}: success.start and success.finish must be given together`);
    }
    for (const key of ['adoption', 'retention', 'completion']) {
      if (!Object.hasOwn(success, key)) continue;
      if (isRateBar(success[key])) overrides[key] = success[key];
      else problems.push(`${id}: success.${key} must be a number above 0 and at most 1`);
    }
    if (Object.hasOwn(success, 'completion') && !(Object.hasOwn(success, 'start') && Object.hasOwn(success, 'finish'))) {
      problems.push(`${id}: success.completion needs success.start and success.finish`);
    }
    if (Object.hasOwn(success, 'frequency')) {
      const value = success.frequency;
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) overrides.frequency = value;
      else problems.push(`${id}: success.frequency must be a number above 0`);
    }
  }
  const tierBars = TIER_BARS[out.tier];
  const completes = out.start !== null && out.finish !== null;
  out.bars = {
    adoption: overrides.adoption ?? tierBars.adoption,
    retention: overrides.retention ?? tierBars.retention,
    frequency: overrides.frequency ?? tierBars.frequency,
    completion: completes ? (overrides.completion ?? COMPLETION_BAR) : null,
  };
  return out;
}

/**
 * Check a plan object. Returns `{ features: [{ id, description, added, events, success }] }` in
 * plan order, where `events` lists the event ids and `success` is what `checkSuccess` resolves;
 * or throws an InputError naming every problem.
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
    const { description, added, events, success } = entry;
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
    features.push({ id, description, added, events: eventIds, success: checkSuccess(id, success, eventIds, problems) });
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
