/** Small wording helpers shared by the verdict rules and the renderer. */

/** `n` with its noun, singular or plural, such as `1 person` or `3 people`. */
export function count(n, singular, plural = `${singular}s`) {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** `word` after its indefinite article, such as `a core` or `an occasional`. */
export function withArticle(word) {
  return `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
}
