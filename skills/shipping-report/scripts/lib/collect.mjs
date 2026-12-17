/**
 * The collector: runs each source's reader against the store, so every source is read
 * incrementally from its own cursor.
 *
 * A reader is `{ source, file, read({ cursor, has, save }) }`:
 * - `source` names its cursor in `cursors.json` (`github`, `reverts`, `archon`, `transcripts`);
 * - `file` is the JSONL file its records are stored in;
 * - `read` gets the cursor saved by the last run (or null), `has(id)` to tell whether a record
 *   is already stored, and `save(records, cursor)` to store a batch and advance the cursor.
 *
 * `save` writes the records before the cursor, so a run that stops between the two only reads
 * that batch again next time. A reader calls `save` after each batch it finishes, so an
 * interrupted run keeps everything it got before the interruption.
 */

import { readCursors, readRecords, saveCursor, saveRecords } from './store.mjs';

/** Run every reader in turn. Returns `{ [source]: { saved, stored } }`. */
export function collect({ dir, readers }) {
  const result = {};
  for (const reader of readers) {
    const ids = new Set(readRecords(dir, reader.file).map((r) => r.id));
    let saved = 0;
    reader.read({
      cursor: readCursors(dir)[reader.source] ?? null,
      has: (id) => ids.has(id),
      save(records, cursor) {
        saveRecords(dir, reader.file, records);
        for (const r of records) ids.add(r.id);
        saved += records.length;
        if (cursor !== undefined) saveCursor(dir, reader.source, cursor);
      },
    });
    result[reader.source] = { saved, stored: ids.size };
  }
  return result;
}
