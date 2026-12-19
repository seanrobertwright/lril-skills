/**
 * The size limits the writers put on a record (`RECORD_LIMITS` in `templates/core/track.ts` and
 * `templates/tauri-rust/record.rs`), for the plan check: a plan whose names or props would pass
 * them makes records every writer drops. Lengths count UTF-16 code units, as JavaScript's
 * `length` does. The templates are copied into apps and cannot import this file, so
 * `template-tests/limits.test.mjs` checks that all three agree.
 */
export const RECORD_LIMITS = Object.freeze({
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
});
