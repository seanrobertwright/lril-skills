/**
 * The events file: `events.yaml` in the data folder (`~/.productivity/` by default), beside
 * `config.json`. Each entry is a moment worth relating the numbers to, such as adopting Archon,
 * first using Quay or switching models. Dated entries become markers on every chart; an undated
 * entry is kept for later and shows nowhere until it is given a date.
 *
 * The file is a YAML list of entries, read by a small parser for this shape only (the skill has
 * no dependencies):
 *
 *     - name: Archon adopted
 *       date: 2026-10-09
 *       channel: archon
 *     - name: Software Factory adopted
 *       date:
 *       channel: factory
 *
 * `name` is required. `date` is `YYYY-MM-DD`, or empty for an undated entry. `channel` is
 * optional and says the entry is when that channel was adopted; the `archon` entry's date is
 * where the same-period comparison starts. Values may be quoted, and `#` starts a comment.
 *
 * Parsed at the boundary: a line that is not `key: value`, a missing name, an unknown key, a
 * malformed date, an unknown channel or a channel named twice stops the run with a ConfigError
 * naming the entry (by position and name) and the problem.
 */

import fs from 'node:fs';
import path from 'node:path';

import { ConfigError } from './config.mjs';
import { isDate } from './dates.mjs';
import { CHANNELS } from './quality.mjs';

export const EVENTS_FILE = 'events.yaml';
/** When Archon was adopted, and so where its run history starts; the seeded archon entry's date. */
export const ARCHON_ADOPTED = '2026-10-09';
const KEYS = ['name', 'date', 'channel'];
/** Channels an event may mark the adoption of; `local` is a label for past work, not a channel one adopts. */
const EVENT_CHANNELS = CHANNELS.filter((c) => c !== 'local');

export const DEFAULT_EVENTS = `# Events for /shipping-report. Each dated entry is a marker on every chart.
# An entry with an empty date shows nowhere until you give it one (YYYY-MM-DD).
# "channel" marks the date a channel was adopted; the archon entry is where the
# same-period comparison starts.
- name: Archon adopted
  date: ${ARCHON_ADOPTED}
  channel: archon
- name: Software Factory adopted
  date:
  channel: factory
`;

/** Strip a trailing `# comment` that is outside quotes. */
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

/** A scalar value: quotes removed, `~`, `null` and empty read as null. */
function scalar(text) {
  const v = text.trim();
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0]) return v.slice(1, -1);
  if (v === '' || v === '~' || v === 'null') return null;
  return v;
}

/** Split the text into raw entries: `{ fields: Map, lines: [{ n, text }] }`, plus file-level problems. */
function readEntries(text) {
  const entries = [];
  const problems = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const n = i + 1;
    const line = stripComment(raw).trimEnd();
    if (line.trim() === '') return;
    let body = line;
    if (/^-(\s|$)/.test(line)) {
      entries.push({ fields: [], bad: [] });
      body = line.slice(1);
    } else if (!/^\s/.test(line) || entries.length === 0) {
      problems.push(`line ${n}: each entry starts with "- "`);
      return;
    }
    if (body.trim() === '') return;
    const entry = entries.at(-1);
    const match = /^\s*([A-Za-z]\w*)\s*:(?:\s(.*))?$/.exec(body) ?? /^\s*([A-Za-z]\w*)\s*:$/.exec(body);
    if (!match) entry.bad.push(n);
    else entry.fields.push({ key: match[1], value: scalar(match[2] ?? '') });
  });
  return { entries, problems };
}

function parseEvents(text) {
  const { entries, problems } = readEntries(text);
  const events = [];
  const channelEntry = new Map();
  entries.forEach(({ fields, bad }, i) => {
    const position = i + 1;
    const values = Object.fromEntries(fields.filter((f) => KEYS.includes(f.key)).map((f) => [f.key, f.value]));
    const name = values.name ?? null;
    const where = name === null ? `entry ${position}` : `entry ${position} ("${name}")`;
    for (const n of bad) problems.push(`${where}, line ${n}: expected "key: value"`);
    const seen = new Set();
    for (const { key } of fields) {
      if (!KEYS.includes(key)) problems.push(`${where}: ${key}: unknown key (allowed: ${KEYS.join(', ')})`);
      else if (seen.has(key)) problems.push(`${where}: ${key}: given twice`);
      seen.add(key);
    }
    if (name === null) problems.push(`${where}: name: missing`);
    const date = values.date ?? null;
    if (date !== null && !isDate(date)) problems.push(`${where}: date "${date}" is not a real date in YYYY-MM-DD form`);
    const channel = values.channel ?? null;
    if (channel !== null) {
      if (!EVENT_CHANNELS.includes(channel)) {
        problems.push(`${where}: channel "${channel}" is not one of ${EVENT_CHANNELS.join(', ')}`);
      } else if (channelEntry.has(channel)) {
        problems.push(`${where}: channel "${channel}" is already given by entry ${channelEntry.get(channel)}`);
      } else channelEntry.set(channel, position);
    }
    events.push({ name, date, channel });
  });
  return { events, problems };
}

/**
 * Read the events from `dir`, writing the seeded file first when there is none.
 * Returns `{ events: [{ name, date, channel }], file, created }`; `date` and `channel` may be null.
 */
export function loadEvents(dir) {
  const file = path.join(dir, EVENTS_FILE);
  let created = false;
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, DEFAULT_EVENTS, { flag: 'wx' });
    created = true;
  }
  const { events, problems } = parseEvents(fs.readFileSync(file, 'utf8'));
  if (problems.length) throw new ConfigError(problems, file);
  return { events, file, created };
}
