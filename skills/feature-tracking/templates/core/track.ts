// feature-tracking template: core/track.ts v3
/**
 * The logger core. `track('<feature>.<event>', props)` assembles a v1 record and hands it to a
 * `Sink`. The call is typed from the tracking plan: an undeclared event, wrong or missing props,
 * or an event of a retired feature fail to compile. At run time no plan is consulted, so a record
 * for an event the plan does not declare (sent from code that is not type-checked) is still
 * appended, never dropped.
 */

import { utcTimestamp } from './clock.ts';

// ---------------------------------------------------------------------------------------------
// The tracking plan's shape

/** A prop's declared type: a string, a number, a boolean, or one of a fixed list of strings. */
export type PropType = 'string' | 'number' | 'boolean' | readonly string[];

export interface EventSpec {
  readonly formerly?: readonly string[];
  readonly props?: { readonly [prop: string]: PropType };
}

export interface FeatureSpec {
  readonly description: string;
  readonly added: string;
  readonly retired?: string;
  readonly formerly?: readonly string[];
  readonly success?: {
    readonly expect?: 'core' | 'regular' | 'occasional';
    readonly use?: readonly string[];
    readonly start?: string;
    readonly finish?: string;
    readonly adoption?: number;
    readonly retention?: number;
    readonly frequency?: number;
    readonly completion?: number;
  };
  readonly events: { readonly [event: string]: EventSpec };
}

export interface Plan {
  readonly [feature: string]: FeatureSpec;
}

/** The ids of features that are not retired. */
type LiveFeature<P extends Plan> = {
  [F in keyof P & string]: P[F] extends { readonly retired: string } ? never : F;
}[keyof P & string];

/** Every `<feature>.<event>` name `track()` accepts for plan `P`. Retired features are left out. */
export type EventName<P extends Plan> = {
  [F in LiveFeature<P>]: `${F}.${keyof P[F]['events'] & string}`;
}[LiveFeature<P>];

type PropValue<T> = T extends 'string'
  ? string
  : T extends 'number'
    ? number
    : T extends 'boolean'
      ? boolean
      : T extends readonly (infer U)[]
        ? U
        : never;

type EventSpecOf<P extends Plan, N> = N extends `${infer F}.${infer E}`
  ? F extends keyof P
    ? E extends keyof P[F]['events']
      ? P[F]['events'][E]
      : never
    : never
  : never;

/** The props object event `N` takes: every declared prop, each with its declared type. */
export type PropsOf<P extends Plan, N> =
  EventSpecOf<P, N> extends { readonly props: infer Declared }
    ? { -readonly [K in keyof Declared]: PropValue<Declared[K]> }
    : Record<string, never>;

/** Props are optional only for an event that declares none. */
type TrackArgs<P extends Plan, N> = {} extends PropsOf<P, N> ? [props?: PropsOf<P, N>] : [props: PropsOf<P, N>];

// ---------------------------------------------------------------------------------------------
// Records and the Sink

/** The record format version. Bumped only on a breaking change, never for a new optional field. */
export const RECORD_VERSION = 1;

export type Runtime = 'tauri' | 'electron' | 'web';

export type PropValueOnDisk = string | number | boolean;

/** One v1 record: one flat JSON object per line of a run file. */
export interface LogRecord {
  v: number;
  ts: string;
  seq: number;
  name: string;
  props: { [prop: string]: PropValueOnDisk };
  install: string;
  run: string;
  app: string;
  os: string;
  runtime: Runtime;
  dev: boolean;
  user?: string;
}

/** A finished run file. `id` is its name relative to the log folder; `file` is its full path. */
export interface Batch {
  id: string;
  file: string;
}

/**
 * Where records go. The core calls only `append`; the export menu and any later uploader call
 * the rest.
 */
export interface Sink {
  append(record: LogRecord): void | Promise<void>;
  /** Every run file except the one being written. */
  finished(): Promise<Batch[]>;
  /** Moves a finished run file into `sent/`. Never deletes it. */
  markSent(batch: Batch): Promise<void>;
  /** A zip of every run file, including `sent/` and the current run so far. */
  export(): Promise<Uint8Array>;
}

// ---------------------------------------------------------------------------------------------
// Sessions

/** Where the install id lives between launches, for example a file in the app's data folder. */
export interface InstallIdStore {
  read(): string | null;
  write(id: string): void;
}

/** Everything a record carries that stays the same for a whole run. */
export interface Session {
  install: string;
  run: string;
  app: string;
  os: string;
  runtime: Runtime;
  dev: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUNTIMES: readonly string[] = ['tauri', 'electron', 'web'];

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * Call once per launch. The install id is read from `store`, or made and written there on the
 * first launch (or when the stored value is not a UUID). The run id is new on every call.
 */
export function startSession(options: {
  store: InstallIdStore;
  randomId?: () => string;
}): { install: string; run: string } {
  const randomId = options.randomId ?? (() => globalThis.crypto.randomUUID());
  let install = options.store.read();
  if (!isUuid(install)) {
    install = randomId();
    options.store.write(install);
  }
  return { install, run: randomId() };
}

const RECORD_FIELDS: readonly string[] = ['v', 'ts', 'seq', 'name', 'props', 'install', 'run', 'app', 'os', 'runtime', 'dev', 'user'];
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** `<feature>.<event>` with no whitespace, as the Rust writer counts it: `\s` plus U+0085 (NEL). */
const NAME_RE = /^[^.\s\u0085]+\.[^\s\u0085]+$/;

function isFlatValue(value: unknown): value is PropValueOnDisk {
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

/**
 * Size limits on a record received from outside the process, so one bad sender cannot fill the
 * disk. Lengths count UTF-16 code units, as JavaScript's `length` does.
 */
export const RECORD_LIMITS = {
  /** The longest `name`, `<feature>.<event>`. */
  nameLength: 200,
  /** The most keys in `props`. */
  propsKeys: 32,
  /** The longest prop key. */
  propKeyLength: 64,
  /** The longest string prop value. */
  stringPropLength: 256,
  /** The longest `user` label. */
  userLength: 128,
} as const;

/**
 * Checks a value received from outside the process (for example over IPC) against the v1 record
 * format and `RECORD_LIMITS`. Returns the record, or throws a TypeError naming the first problem.
 * The event name is checked for its `<feature>.<event>` shape and length only, never against the
 * plan, so undeclared events pass.
 */
export function parseRecord(value: unknown): LogRecord {
  const fail = (problem: string): never => {
    throw new TypeError(`feature-tracking: not a v1 record: ${problem}`);
  };
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return fail('not an object');
  const r = value as { [key: string]: unknown };
  for (const key of Object.keys(r)) if (!RECORD_FIELDS.includes(key)) fail(`unexpected field ${key}`);
  if (r.v !== RECORD_VERSION) fail(`v is not ${RECORD_VERSION}`);
  if (typeof r.ts !== 'string' || !TS_RE.test(r.ts)) fail('ts is not ISO 8601 UTC with milliseconds');
  if (!Number.isInteger(r.seq) || (r.seq as number) < 1) fail('seq is not a positive integer');
  if (typeof r.name !== 'string' || !NAME_RE.test(r.name)) fail('name is not <feature>.<event>');
  if ((r.name as string).length > RECORD_LIMITS.nameLength) fail(`name is longer than ${RECORD_LIMITS.nameLength}`);
  const props = r.props;
  if (props === null || typeof props !== 'object' || Array.isArray(props)) fail('props is not an object');
  const entries = Object.entries(props as object);
  if (entries.length > RECORD_LIMITS.propsKeys) fail(`props has more than ${RECORD_LIMITS.propsKeys} keys`);
  for (const [key, prop] of entries) {
    if (key.length > RECORD_LIMITS.propKeyLength) fail(`a prop key is longer than ${RECORD_LIMITS.propKeyLength}`);
    if (!isFlatValue(prop)) fail(`prop ${key} is not flat`);
    if (typeof prop === 'string' && prop.length > RECORD_LIMITS.stringPropLength) {
      fail(`prop ${key} is longer than ${RECORD_LIMITS.stringPropLength}`);
    }
  }
  for (const key of ['install', 'run', 'app', 'os']) {
    if (typeof r[key] !== 'string' || (r[key] as string).length === 0) fail(`${key} is not a non-empty string`);
  }
  if (!RUNTIMES.includes(r.runtime as string)) fail('runtime is not tauri, electron or web');
  if (typeof r.dev !== 'boolean') fail('dev is not a boolean');
  if (Object.hasOwn(r, 'user')) {
    if (typeof r.user !== 'string' || r.user.length === 0) fail('user is not a non-empty string');
    if ((r.user as string).length > RECORD_LIMITS.userLength) fail(`user is longer than ${RECORD_LIMITS.userLength}`);
  }
  return r as unknown as LogRecord;
}

function checkSession(session: Session): void {
  for (const key of ['install', 'run', 'app', 'os'] as const) {
    const value: unknown = session?.[key];
    if (typeof value !== 'string' || value.length === 0) {
      throw new TypeError(`feature-tracking: session.${key} must be a non-empty string`);
    }
  }
  if (!RUNTIMES.includes(session.runtime)) {
    throw new TypeError(`feature-tracking: session.runtime must be one of ${RUNTIMES.join(', ')}`);
  }
  if (typeof session.dev !== 'boolean') throw new TypeError('feature-tracking: session.dev must be a boolean');
}

// ---------------------------------------------------------------------------------------------
// The tracker

export interface Tracker<P extends Plan> {
  /** Records one use. Never throws: a sink failure goes to `onError`. Does nothing while off. */
  track<N extends EventName<P>>(name: N, ...args: TrackArgs<P, N>): void;
  /**
   * Sets the optional `user` label carried by later records, or clears it with `undefined`.
   * Throws a TypeError, and keeps the label it had, for an empty label or one longer than
   * `RECORD_LIMITS.userLength`, which the writers would refuse.
   */
  setUser(label: string | undefined): void;
}

export interface TrackerOptions {
  sink: Sink;
  session: Session;
  /** The off switch, checked on every call. Nothing reaches the sink while it returns false. */
  enabled: () => boolean;
  /** Epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
  onError?: (error: unknown) => void;
}

/** Keeps only flat string, finite number and boolean values, the only kinds v1 props carry. */
function flatProps(props: unknown): LogRecord['props'] {
  const out: LogRecord['props'] = {};
  if (props === null || typeof props !== 'object') return out;
  for (const [key, value] of Object.entries(props)) {
    if (isFlatValue(value)) out[key] = value;
  }
  return out;
}

/**
 * Makes a tracker. Its `seq` starts at 1 and counts the records it hands to the sink; calls made
 * while tracking is off do not use a number. A writer that several trackers share (the Electron
 * main-process writer or the Tauri Rust writer) stamps its own per-run `seq` over this one, so
 * keys stay unique across windows.
 */
export function createTracker<P extends Plan = Plan>(options: TrackerOptions): Tracker<P> {
  checkSession(options.session);
  if (typeof options.enabled !== 'function') throw new TypeError('feature-tracking: enabled must be a function');
  const { sink } = options;
  const session = { ...options.session };
  const now = options.now ?? Date.now;
  const report = options.onError ?? ((error: unknown) => console.warn('feature-tracking:', error));
  const onError = (error: unknown): void => {
    try {
      report(error);
    } catch {
      // A failing error handler must not reach the app either.
    }
  };
  let seq = 0;
  let user: string | undefined;

  function track(name: string, props?: unknown): void {
    try {
      if (!options.enabled()) return;
      seq += 1;
      const record: LogRecord = {
        v: RECORD_VERSION,
        ts: utcTimestamp(now()),
        seq,
        name,
        props: flatProps(props),
        install: session.install,
        run: session.run,
        app: session.app,
        os: session.os,
        runtime: session.runtime,
        dev: session.dev,
      };
      if (user !== undefined) record.user = user;
      const pending: unknown = sink.append(record);
      if (pending instanceof Promise) pending.catch(onError);
    } catch (error) {
      onError(error);
    }
  }

  function setUser(label: string | undefined): void {
    if (label !== undefined && (typeof label !== 'string' || label.length === 0 || label.length > RECORD_LIMITS.userLength)) {
      throw new TypeError(`feature-tracking: a user label must be 1 to ${RECORD_LIMITS.userLength} characters`);
    }
    user = label;
  }

  return { track: track as Tracker<P>['track'], setUser };
}
