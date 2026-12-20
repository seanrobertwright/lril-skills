/**
 * Qualitative notes: the hand-kept `notes.md` beside an app's inbox, matched to plan features.
 *
 * The file has one `## <feature id>` heading per feature (`## app` for notes about the app as a
 * whole) and bullets (`- `, `* ` or `+ `) that start with a `YYYY-MM-DD` date, such as
 * `- 2026-12-10, Priya: never found the export button`. An indented line under a bullet
 * continues it. A `#` heading ends the current section; deeper headings and other lines are
 * ignored.
 *
 * - A heading resolves through the plan's `formerly` feature aliases. `## app` is always
 *   allowed: its notes go to the plan's `app` feature when it declares one, and to the app-level
 *   notes otherwise. Bullets under any other heading that names no plan feature (retired ones
 *   included) are not shown; the heading is listed in `unmatched` with its bullet count.
 * - These lines are set aside and listed with their line numbers: a bullet with no valid date,
 *   a bullet outside any `##` section, a `#` line with no space after its `#`s (which also ends
 *   the current section, so the bullets after it are set aside too), and an indented bullet with
 *   no dated bullet above it.
 * - Only bullets dated inside the report window are shown; the rest are counted as earlier or
 *   later. A retired feature's window starts with its first note, matching its lifetime numbers,
 *   so only its later notes are left out. At most MAX_LISTED notes are listed per feature, and each note's text and each
 *   set-aside line is cut to MAX_TEXT characters.
 *
 * Notes are display only: nothing here reads or changes a measure or a verdict.
 */

import fs from 'node:fs';
import path from 'node:path';

import { isoDay, parseDay } from './dates.mjs';
import { MAX_LISTED, addCapped, cappedList } from './capped.mjs';

/** The largest notes file read, in bytes. A hand-kept file is far smaller. */
export const MAX_NOTES_BYTES = 8 * 1024 * 1024;

/** The longest note text, or set-aside line, kept, in characters; longer ones end in "…". */
export const MAX_TEXT = 1000;

/** The id of the app pseudo-feature, whose heading is always allowed. */
export const APP_ID = 'app';

const HEADING_RE = /^(#{1,6})(?:\s+(.*?))?\s*$/;
const BULLET_RE = /^[-*+]\s+(.*)$/;
const INDENTED_BULLET_RE = /^\s+[-*+]\s/;
const DATED_RE = /^(\d{4}-\d{2}-\d{2})(?=$|[\s,:;])[\s,:;]*(.*)$/;

/** The notes file for `app` under the data home `home`. */
export function notesPath(home, app) {
  return path.join(home, app, 'notes.md');
}

function unreadable(reason) {
  return { found: true, error: `notes.md could not be read: ${reason}`, text: '' };
}

/**
 * Read the notes file at `file` through one file descriptor, reading at most one byte more than
 * MAX_NOTES_BYTES. Returns `{ found, error, text }`: a missing file gives `found: false` and no
 * error; anything that is not a regular file, cannot be read, or is too large gives an error.
 */
export function readNotes(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch (err) {
    if (err.code === 'ENOENT') return { found: false, error: null, text: '' };
    return unreadable(err.code ?? err.message);
  }
  try {
    if (!fs.fstatSync(fd).isFile()) return unreadable('not a regular file');
    const buf = Buffer.alloc(MAX_NOTES_BYTES + 1);
    let length = 0;
    while (length < buf.length) {
      const n = fs.readSync(fd, buf, length, buf.length - length, null);
      if (n === 0) break;
      length += n;
    }
    if (length > MAX_NOTES_BYTES) return unreadable(`larger than ${MAX_NOTES_BYTES} bytes`);
    return { found: true, error: null, text: buf.toString('utf8', 0, length) };
  } catch (err) {
    return unreadable(err.code ?? err.message);
  } finally {
    fs.closeSync(fd);
  }
}

/** `text` cut to MAX_TEXT characters, ending in "…" when cut. */
function clip(text) {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

/**
 * Split notes text into sections and set-aside lines. Returns
 * `{ sections: [{ heading, bullets: [{ dayMs, text }] }], setAside: { count, examples } }`, both in
 * file order, where `examples` holds at most MAX_LISTED `{ line, heading, text, reason }`; `line`
 * is 1-based and `heading` is null outside any section.
 */
export function parseNotes(text) {
  const sections = [];
  const setAside = cappedList();
  let section = null;
  let last = null;
  const aside = (i, line, reason) =>
    addCapped(setAside, { line: i + 1, heading: section === null ? null : clip(section.heading), text: clip(line.trim()), reason });
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trimEnd();
    if (line.startsWith('#')) {
      last = null;
      const heading = HEADING_RE.exec(line);
      if (heading === null) {
        section = null;
        aside(i, line, 'a heading needs a space after its #s; the bullets after it are set aside too');
      } else if (heading[1].length === 2) {
        section = { heading: (heading[2] ?? '').replace(/\s+#+$/, '').trim(), bullets: [] };
        sections.push(section);
      } else if (heading[1].length === 1) section = null;
      return;
    }
    const bullet = BULLET_RE.exec(line);
    if (bullet) {
      last = null;
      if (section === null) {
        aside(i, line, 'not under a ## feature heading');
        return;
      }
      const dated = DATED_RE.exec(bullet[1].trim());
      const dayMs = dated ? parseDay(dated[1]) : null;
      if (dayMs === null) {
        aside(i, line, 'does not start with a YYYY-MM-DD date');
        return;
      }
      last = { dayMs, text: clip(dated[2]) };
      section.bullets.push(last);
      return;
    }
    if (/^\s+\S/.test(line)) {
      if (last !== null) {
        if (last.text.length < MAX_TEXT) last.text = clip(`${last.text} ${line.trim()}`.trim());
      } else if (INDENTED_BULLET_RE.test(line)) aside(i, line, 'an indented bullet with no dated bullet above it');
    } else if (line === '') last = null;
  });
  return { sections, setAside };
}

function bucket() {
  return { dated: [], earlier: 0, later: 0 };
}

function addBullets(entry, bullets, fromMs, toMs) {
  for (const b of bullets) {
    if (b.dayMs < fromMs) entry.earlier += 1;
    else if (b.dayMs >= toMs) entry.later += 1;
    else entry.dated.push(b);
  }
}

/** A bucket as notes: `{ inWindow, shown, earlier, later }`, `shown` newest first and capped. */
function finish({ dated, earlier, later }) {
  const shown = dated
    .map((b, order) => ({ b, order }))
    .sort((x, y) => y.b.dayMs - x.b.dayMs || x.order - y.order)
    .slice(0, MAX_LISTED)
    .map(({ b }) => ({ date: isoDay(b.dayMs), text: b.text }));
  return { inWindow: dated.length, shown, earlier, later };
}

/**
 * Match parsed notes to the plan's features for the window `[fromMs, toMs)`, or, for a retired
 * feature, for everything before `toMs`, as its numbers are (so it has no earlier notes). Returns
 * `{ byFeature: Map<id, notes>, app: notes, unmatched: { count, examples: [{ heading, bullets }] } }`
 * where notes is `{ inWindow, shown: [{ date, text }], earlier, later }`: `inWindow` counts every
 * note dated in the window and `shown` lists at most MAX_LISTED of them, newest first and in file
 * order within a day. `app` holds the `## app` notes when the plan declares no `app` feature, and
 * no notes otherwise. `unmatched` counts distinct headings and lists at most MAX_LISTED in file
 * order, each with its bullets summed over every section that uses it.
 */
export function matchNotes(parsed, plan, { fromMs, toMs }) {
  const ids = new Set(plan.features.map((f) => f.id));
  // A retired feature's numbers count every record up to the window's end, so its notes do too.
  const retired = new Set(plan.features.filter((f) => f.retired !== null).map((f) => f.id));
  const collected = new Map();
  const appBucket = bucket();
  const unmatchedCounts = new Map();
  for (const { heading, bullets } of parsed.sections) {
    const id = plan.resolveFeature(heading);
    if (ids.has(id)) {
      if (!collected.has(id)) collected.set(id, bucket());
      addBullets(collected.get(id), bullets, retired.has(id) ? -Infinity : fromMs, toMs);
    } else if (heading === APP_ID) addBullets(appBucket, bullets, fromMs, toMs);
    else unmatchedCounts.set(heading, (unmatchedCounts.get(heading) ?? 0) + bullets.length);
  }
  const byFeature = new Map();
  for (const [id, entry] of collected) byFeature.set(id, finish(entry));
  const unmatched = cappedList();
  for (const [heading, n] of unmatchedCounts) addCapped(unmatched, { heading: clip(heading), bullets: n });
  return { byFeature, app: finish(appBucket), unmatched };
}

/** The notes for a feature with none. */
export function noNotes() {
  return { inWindow: 0, shown: [], earlier: 0, later: 0 };
}
