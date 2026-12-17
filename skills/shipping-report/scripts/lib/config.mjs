/**
 * The shipping-report config: `config.json` in the data folder (`~/.productivity/` by default).
 * Created with defaults on first run, and parsed at the boundary: an unknown key, an empty
 * string, a malformed date, an unknown time zone or a malformed repo name stops the run with a
 * message naming the key and the problem.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isDate, isTimeZone, systemTimeZone } from './dates.mjs';

export const CONFIG_FILE = 'config.json';
export const DEFAULT_BASELINE = '2026-01-01';
const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const KEYS = ['baseline', 'exclude', 'timeZone'];

export class ConfigError extends Error {
  constructor(problems, file) {
    super(`${file ?? 'config'} is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** The data folder: `$SHIPPING_REPORT_HOME` when set (tests), else `~/.productivity`. */
export function dataDir(env = process.env) {
  const override = env.SHIPPING_REPORT_HOME;
  if (override !== undefined) {
    if (override.trim() === '') throw new ConfigError(['SHIPPING_REPORT_HOME: must not be empty']);
    return path.resolve(override);
  }
  return path.join(os.homedir(), '.productivity');
}

export function defaultConfig() {
  return { baseline: DEFAULT_BASELINE, exclude: [], timeZone: systemTimeZone() };
}

/** Validate a parsed config object. Returns the config, or throws a ConfigError. */
export function parseConfig(raw, file) {
  const problems = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError(['the file must hold a JSON object'], file);
  }
  for (const key of Object.keys(raw)) {
    if (!KEYS.includes(key)) problems.push(`${key}: unknown key (allowed: ${KEYS.join(', ')})`);
  }
  for (const key of KEYS) {
    if (!Object.hasOwn(raw, key)) problems.push(`${key}: missing`);
  }

  if (Object.hasOwn(raw, 'baseline')) {
    const v = raw.baseline;
    if (typeof v !== 'string' || v.trim() === '') problems.push('baseline: must be a non-empty date string');
    else if (!isDate(v)) problems.push(`baseline: "${v}" is not a real date in YYYY-MM-DD form`);
  }

  if (Object.hasOwn(raw, 'timeZone')) {
    const v = raw.timeZone;
    if (typeof v !== 'string' || v.trim() === '') problems.push('timeZone: must be a non-empty string');
    else if (!isTimeZone(v)) problems.push(`timeZone: "${v}" is not a known IANA time zone`);
  }

  if (Object.hasOwn(raw, 'exclude')) {
    const v = raw.exclude;
    if (!Array.isArray(v)) problems.push('exclude: must be a list of "owner/repo" strings');
    else {
      v.forEach((entry, i) => {
        if (typeof entry !== 'string' || entry.trim() === '') problems.push(`exclude[${i}]: must not be empty`);
        else if (!REPO_RE.test(entry)) problems.push(`exclude[${i}]: "${entry}" is not in owner/repo form`);
      });
    }
  }

  if (problems.length) throw new ConfigError(problems, file);
  return {
    baseline: raw.baseline,
    timeZone: raw.timeZone,
    exclude: raw.exclude.map((r) => r.toLowerCase()),
  };
}

/**
 * Read the config from `dir`, writing the defaults first when there is none.
 * Returns `{ config, file, created }`.
 */
export function loadConfig(dir) {
  const file = path.join(dir, CONFIG_FILE);
  let created = false;
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(defaultConfig(), null, 2)}\n`, { flag: 'wx' });
    created = true;
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ConfigError([`not valid JSON (${err.message})`], file);
  }
  return { config: parseConfig(raw, file), file, created };
}
