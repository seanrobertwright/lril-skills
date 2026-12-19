/**
 * Qualitative notes: the hand-kept `notes.md` beside an app's inbox, matched to plan features.
 *
 * The file has one `## <feature id>` heading per feature (`## app` for the app pseudo-feature) and
 * bullets (`- ` or `* `) that start with a `YYYY-MM-DD` date, such as
 * `- 2026-12-10, Priya: never found the export button`. An indented line that is not a bullet
 * continues the bullet above it. A `#` heading ends the current section; deeper headings and
 * other lines are ignored.
 *
 * - A heading resolves through the plan's `formerly` feature aliases. Bullets under a heading
 *   that names no plan feature (retired ones included) are not shown; the heading is listed in
 *   `unmatched` with its bullet count.
 * - A bullet with no valid date, or outside any `##` section, is set aside and listed, never
 *   dropped silently.
 * - Only bullets dated inside the report window are shown; the rest are counted as earlier or
 *   later.
 *
 * Notes are display only: nothing here reads or changes a measure or a verdict.
 */

import fs from 'node:fs';
import path from 'node:path';

import { isoDay, parseDay } from './dates.mjs';

/** The largest notes file read, in bytes. A hand-kept file is far smaller. */
export const MAX_NOTES_BYTES = 8 * 1024 * 1024;

const HEADING_RE = /^(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const BULLET_RE = /^[-*]\s+(.*)$/;
const DATED_RE = /^(\d{4}-\d{2}-\d{2})(?=$|[\s,:;])[\s,:;]*(.*)$/;

/** The notes file for `app` under the data home `home`. */
export function notesPath(home, app) {
  return path.join(home, app, 'notes.md');
}

/**
 * Read the notes file at `file`. Returns `{ found, error, text }`: a missing file gives
 * `found: false` and no error; a file that cannot be read, or is too large, gives an error message.
 */
export function readNotes(file) {
  let size;
  try {
    size = fs.statSync(file).size;
  } catch (err) {
    if (err.code === 'ENOENT') return { found: false, error: null, text: '' };
    return { found: true, error: `notes.md could not be read: ${err.code ?? err.message}`, text: '' };
  }
  if (size > MAX_NOTES_BYTES) {
    return { found: true, error: `notes.md could not be read: larger than ${MAX_NOTES_BYTES} bytes`, text: '' };
  }
  try {
    return { found: true, error: null, text: fs.readFileSync(file, 'utf8') };
  } catch (err) {
    return { found: true, error: `notes.md could not be read: ${err.code ?? err.message}`, text: '' };
  }
}

/**
 * Split notes text into sections and set-aside bullets. Returns
 * `{ sections: [{ heading, bullets: [{ dayMs, text }] }], setAside: [{ line, heading, text, reason }] }`,
 * both in file order; `line` is 1-based and `heading` is null outside any section.
 */
export function parseNotes(text) {
  const sections = [];
  const setAside = [];
  let section = null;
  let last = null;
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trimEnd();
    const heading = HEADING_RE.exec(line);
    if (heading) {
      last = null;
      if (heading[1].length === 2) {
        section = { heading: (heading[2] ?? '').trim(), bullets: [] };
        sections.push(section);
      } else if (heading[1].length === 1) section = null;
      return;
    }
    const bullet = BULLET_RE.exec(line);
    if (bullet) {
      last = null;
      if (section === null) {
        setAside.push({ line: i + 1, heading: null, text: line, reason: 'not under a ## feature heading' });
        return;
      }
      const dated = DATED_RE.exec(bullet[1].trim());
      const dayMs = dated ? parseDay(dated[1]) : null;
      if (dayMs === null) {
        setAside.push({ line: i + 1, heading: section.heading, text: line, reason: 'does not start with a YYYY-MM-DD date' });
        return;
      }
      last = { dayMs, text: dated[2] };
      section.bullets.push(last);
      return;
    }
    if (last !== null && /^\s+\S/.test(line)) last.text = `${last.text} ${line.trim()}`.trim();
    else if (line.trim() === '') last = null;
  });
  return { sections, setAside };
}

/**
 * Match parsed notes to the plan's features for the window `[fromMs, toMs)`. Returns
 * `{ byFeature: Map<id, { shown: [{ date, text }], earlier, later }>, unmatched: [{ heading, bullets }] }`.
 * `shown` is newest first, file order within a day; `unmatched` is in file order, one entry per
 * heading as written.
 */
export function matchNotes(parsed, plan, { fromMs, toMs }) {
  const ids = new Set(plan.features.map((f) => f.id));
  const collected = new Map();
  const unmatched = [];
  for (const { heading, bullets } of parsed.sections) {
    const id = plan.resolveFeature(heading);
    if (!ids.has(id)) {
      const known = unmatched.find((u) => u.heading === heading);
      if (known) known.bullets += bullets.length;
      else unmatched.push({ heading, bullets: bullets.length });
      continue;
    }
    if (!collected.has(id)) collected.set(id, { dated: [], earlier: 0, later: 0 });
    const entry = collected.get(id);
    for (const b of bullets) {
      if (b.dayMs < fromMs) entry.earlier += 1;
      else if (b.dayMs >= toMs) entry.later += 1;
      else entry.dated.push(b);
    }
  }
  const byFeature = new Map();
  for (const [id, { dated, earlier, later }] of collected) {
    const shown = dated
      .map((b, order) => ({ b, order }))
      .sort((x, y) => y.b.dayMs - x.b.dayMs || x.order - y.order)
      .map(({ b }) => ({ date: isoDay(b.dayMs), text: b.text }));
    byFeature.set(id, { shown, earlier, later });
  }
  return { byFeature, unmatched };
}

/** The notes for a feature with none. */
export function noNotes() {
  return { shown: [], earlier: 0, later: 0 };
}
