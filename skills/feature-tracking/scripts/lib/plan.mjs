/**
 * The tracking plan: a TypeScript module exporting `plan`, an object of features. It is loaded
 * with Node's built-in type stripping and checked before any record is read.
 *
 * This checks each feature: a non-empty description, an `added` version like `1.2.3`, at least
 * one event, no dot in a feature or event id (an event's full name is `<feature>.<event>`), and no
 * key it does not know. It also refuses what the writers would refuse in every record of an
 * event (`RECORD_LIMITS` in `limits.mjs`): whitespace in a feature or event id, a full name longer
 * than `nameLength`, more than `propsKeys` props, a prop key longer than `propKeyLength`, and a
 * listed prop value longer than `stringPropLength`. It checks the optional fields:
 *
 * - `retired`: the version a feature was retired in, like `1.2.3`, later than `added`
 * - `formerly`, on a feature or an event: its past ids or names, and the conflicts between them
 *   (see `aliases.mjs`)
 * - an event's `props`: each a type of `'string'`, `'number'`, `'boolean'` or a list of strings
 *
 * It also checks the optional `success` object and resolves each feature's bars:
 *
 * - `expect`: the tier, `core`, `regular` or `occasional` (default `regular`)
 * - `use`: the event ids that count as a use (default: all of the feature's events)
 * - `start` and `finish`: a pair of event ids; completion is measured only when both are given
 * - `adoption`, `retention`, `completion`: bar overrides, numbers above 0 and at most 1
 * - `frequency`: a bar override in uses per active week, a number above 0
 */

import { pathToFileURL } from 'node:url';

import { buildNames } from './aliases.mjs';
import { InputError } from './args.mjs';
import { RECORD_LIMITS } from './limits.mjs';
import { COMPLETION_BAR, DEFAULT_TIER, TIERS, TIER_BARS } from './verdict.mjs';
import { atLeast } from './versions.mjs';

/** The Node versions where type stripping is on by default. */
export const TYPE_STRIPPING_NODE = 'Node.js 22.18 or newer (23.6 or newer on the 23 line)';

/**
 * Throw an InputError unless this Node strips TypeScript types, which loading the plan needs.
 * `script` names the calling script (`analyse` or `check-plan`) in the message.
 */
export function requireTypeStripping(script, features = process.features, version = process.version) {
  if (!features?.typescript) {
    throw new InputError(
      `feature-tracking ${script} needs ${TYPE_STRIPPING_NODE} with TypeScript type stripping on, ` +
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

const FEATURE_KEYS = new Set(['description', 'added', 'retired', 'formerly', 'success', 'events']);
const EVENT_KEYS = new Set(['props', 'formerly']);
const PROP_TYPES = new Set(['string', 'number', 'boolean']);

const SUCCESS_KEYS = new Set(['expect', 'use', 'start', 'finish', 'adoption', 'retention', 'frequency', 'completion']);

function isRateBar(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1;
}

function shown(value) {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

/** A plan value as JSON for a message, or as plain text when it has no JSON form. */
function shownJson(value) {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function isPropType(type) {
  if (typeof type === 'string') return PROP_TYPES.has(type);
  return Array.isArray(type) && type.length > 0 && type.every((v) => typeof v === 'string');
}

/** True for an event's short former name (`done`) or a full one (`tags.added`). */
function isEventName(name) {
  if (typeof name !== 'string') return false;
  const parts = name.split('.');
  return parts.length <= 2 && parts.every((part) => part !== '');
}

/** True for a feature id: a non-empty string without a dot. */
function isFeatureId(name) {
  return typeof name === 'string' && name !== '' && !name.includes('.');
}

/**
 * Check a `formerly` list at `where`, pushing each problem onto `problems`. Returns the distinct
 * valid entries.
 */
function checkFormerly(where, formerly, isValid, kind, problems) {
  if (formerly === undefined) return [];
  if (!Array.isArray(formerly)) {
    problems.push(`${where}: formerly must be a list of former ${kind === 'feature' ? 'feature ids' : 'event names'}`);
    return [];
  }
  const out = [];
  for (const name of formerly) {
    if (isValid(name)) out.push(name);
    else if (kind === 'feature') problems.push(`${where}: formerly names ${shown(name)}, which is not a feature id`);
    else problems.push(`${where}: formerly names ${shown(name)}, which is neither an event id nor a full event name like feature.event`);
  }
  return [...new Set(out)];
}

/**
 * Whitespace as the Rust writer counts it (`char::is_whitespace`, plus U+FEFF): JavaScript's `\s`
 * leaves out U+0085 (NEL), so it is added.
 */
const WHITESPACE_RE = /[\s\u0085]/;

/** Check one event entry at `<id>.<eventId>`. Returns its former names. */
function checkEvent(where, entry, problems) {
  for (const key of Object.keys(entry)) {
    if (!EVENT_KEYS.has(key)) problems.push(`${where}: unknown key ${shown(key)}`);
  }
  if (where.length > RECORD_LIMITS.nameLength) {
    problems.push(`${where}: the full event name is longer than ${RECORD_LIMITS.nameLength} characters, so the writers would drop its records`);
  }
  if (Object.hasOwn(entry, 'props')) {
    if (!isPlainObject(entry.props)) problems.push(`${where}: props must be an object`);
    else {
      const props = Object.entries(entry.props);
      if (props.length > RECORD_LIMITS.propsKeys) {
        problems.push(`${where}: declares ${props.length} props; the writers accept at most ${RECORD_LIMITS.propsKeys}`);
      }
      for (const [prop, type] of props) {
        if (prop.length > RECORD_LIMITS.propKeyLength) {
          problems.push(`${where}: prop ${shown(prop)} is longer than ${RECORD_LIMITS.propKeyLength} characters`);
        }
        if (!isPropType(type)) {
          problems.push(
            `${where}: prop ${shown(prop)} has an unknown type ${shownJson(type)}; ` +
              `use 'string', 'number', 'boolean' or a list of strings`,
          );
        } else if (Array.isArray(type)) {
          for (const value of type) {
            if (value.length > RECORD_LIMITS.stringPropLength) {
              problems.push(`${where}: prop ${shown(prop)} lists a value longer than ${RECORD_LIMITS.stringPropLength} characters`);
            }
          }
        }
      }
    }
  }
  return checkFormerly(where, entry.formerly, isEventName, 'event', problems);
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
 * Check a plan object. Returns `{ features, resolve, isKnown, resolveFeature }`, or throws an InputError naming
 * every problem. `features` is
 * `[{ id, description, added, retired, formerly, events, eventFormerly, success }]` in plan
 * order, retired features included, where `retired` is a version or null, `formerly` lists former
 * feature ids, `events` lists the event ids, `eventFormerly` maps each event id to its distinct
 * former names, and `success` is what `checkSuccess` resolves. `resolve(name)` gives a record name's current full name through the aliases, and
 * `isKnown(name)` says whether that is an event the plan declares. `resolveFeature(id)` gives a
 * feature id's current id through the feature aliases.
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
    if (WHITESPACE_RE.test(id)) problems.push(`${shown(id)}: feature id must not contain whitespace`);
    if (!isPlainObject(entry)) {
      problems.push(`${id}: must be an object`);
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!FEATURE_KEYS.has(key)) problems.push(`${id}: unknown key ${shown(key)}`);
    }
    const { description, added, events, success } = entry;
    if (typeof description !== 'string' || description.trim() === '') {
      problems.push(`${id}: description must be a non-empty string`);
    }
    if (typeof added !== 'string' || !VERSION_RE.test(added)) {
      problems.push(`${id}: added must be a version like 1.2.3`);
    }
    let retired = null;
    if (Object.hasOwn(entry, 'retired')) {
      if (typeof entry.retired !== 'string' || !VERSION_RE.test(entry.retired)) {
        problems.push(`${id}: retired must be a version like 1.2.3`);
      } else if (typeof added === 'string' && VERSION_RE.test(added) && atLeast(added, entry.retired)) {
        problems.push(`${id}: retired (${entry.retired}) must be a later version than added (${added})`);
      } else retired = entry.retired;
    }
    const formerly = checkFormerly(id, entry.formerly, isFeatureId, 'feature', problems);
    const eventFormerly = new Map();
    const eventIds = isPlainObject(events) ? Object.keys(events) : [];
    if (eventIds.length === 0) problems.push(`${id}: events must declare at least one event`);
    for (const eventId of eventIds) {
      if (eventId === '') problems.push(`${id}: an event id must not be empty`);
      if (eventId.includes('.')) problems.push(`${id}: event id "${eventId}" must not contain "."`);
      if (WHITESPACE_RE.test(eventId)) problems.push(`${id}: event id ${shown(eventId)} must not contain whitespace`);
      if (!isPlainObject(events[eventId])) problems.push(`${id}: event "${eventId}" must be an object`);
      else eventFormerly.set(eventId, checkEvent(`${id}.${eventId}`, events[eventId], problems));
    }
    features.push({
      id,
      description,
      added,
      retired,
      formerly,
      eventFormerly,
      events: eventIds,
      success: checkSuccess(id, success, eventIds, problems),
    });
  }
  const { resolve, isKnown, resolveFeature } = buildNames(features, problems);
  if (problems.length > 0) throw planError(file, problems);
  return { features, resolve, isKnown, resolveFeature };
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
