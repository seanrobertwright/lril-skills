/**
 * Capped lists: a count of everything added and the first MAX_LISTED items as examples. The inbox
 * result, the notes and the data notes all list problems this way, so a report never grows with
 * the number of problems.
 */

/**
 * The most items any list in the inbox result, the notes or the data notes holds (conflicts,
 * unreadable files, newer schema versions, unknown events, notes, set-aside notes lines); counts
 * always cover them all.
 */
export const MAX_LISTED = 50;

/** An empty capped list: `{ count, examples }`. */
export function cappedList() {
  return { count: 0, examples: [] };
}

/** Count `item` in `list`, and keep it as an example while fewer than MAX_LISTED are kept. */
export function addCapped(list, item) {
  list.count += 1;
  if (list.examples.length < MAX_LISTED) list.examples.push(item);
}
