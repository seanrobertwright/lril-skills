/**
 * Path globs for the line-count exclusion list (`lineCountExclude` in the config).
 *
 * Paths are repo-relative with `/` between folders, as GitHub lists a PR's files. The syntax
 * follows .gitignore where it overlaps:
 *
 * - a glob with no `/` matches a file name in any folder (`*.lock`, `package-lock.json`);
 * - a glob with a `/` matches from the repo root (`docs/*.md`); a leading `/` is allowed;
 * - a trailing `/` matches everything under that folder; `vendor/` matches every file under a
 *   `vendor` folder at any depth, `src/vendor/` only the one under `src`;
 * - `*` matches within one folder, `?` one character, `**` as a whole segment any number of
 *   folders, `[abc]` / `[a-z]` / `[!abc]` one character from a set, and `{a,b}` either text.
 *
 * Backslashes, a leading `!` (negation), `**` inside a segment, nested or unclosed braces and
 * unclosed or empty brackets are rejected with a GlobError naming the problem, so the config
 * parser can stop the run with a clear message.
 */

export class GlobError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'GlobError';
  }
}

const SPECIAL = /[.+^$()|\\]/;

/** The regular-expression source for one folder segment of a glob (no `/` inside). */
function segmentSource(segment) {
  if (segment.includes('**')) throw new GlobError('"**" must be a whole folder segment, as in "a/**/b"');
  let out = '';
  let inBraces = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else if (ch === '[') {
      const close = segment.indexOf(']', i + 2);
      if (close === -1) throw new GlobError('unclosed "["');
      let body = segment.slice(i + 1, close);
      const negate = body.startsWith('!') || body.startsWith('^');
      if (negate) body = body.slice(1);
      if (body === '') throw new GlobError('empty "[]"');
      out += `[${negate ? '^/' : ''}${body.replace(/[\\\]^]/g, '\\$&')}]`;
      i = close;
    } else if (ch === '{') {
      if (inBraces) throw new GlobError('nested "{" is not supported');
      if (segment.indexOf('}', i) === -1) throw new GlobError('unclosed "{"');
      inBraces = true;
      out += '(?:';
    } else if (ch === ',' && inBraces) out += '|';
    else if (ch === '}') {
      if (!inBraces) throw new GlobError('unmatched "}"');
      inBraces = false;
      out += ')';
    } else out += SPECIAL.test(ch) ? `\\${ch}` : ch;
  }
  return out;
}

/** Compile one glob to a RegExp over repo-relative paths. Throws a GlobError when it is invalid. */
export function compileGlob(glob) {
  if (typeof glob !== 'string' || glob.trim() === '') throw new GlobError('empty glob');
  if (glob.includes('\\')) throw new GlobError('use / to separate folders; backslashes are not supported');
  if (glob.startsWith('!')) throw new GlobError('negation with "!" is not supported');
  let pattern = glob.trim();
  const folder = pattern.endsWith('/');
  if (folder) pattern = pattern.replace(/\/+$/, '');
  const anchored = pattern.includes('/');
  pattern = pattern.replace(/^\/+/, '');
  if (pattern === '') throw new GlobError('the glob names no file or folder');
  const segments = pattern.split('/');
  if (!anchored) segments.unshift('**');
  if (folder) segments.push('**');
  let source = '';
  segments.forEach((segment, i) => {
    const last = i === segments.length - 1;
    if (segment === '**') source += last ? '.*' : '(?:[^/]+/)*';
    else source += segmentSource(segment) + (last ? '' : '/');
  });
  return new RegExp(`^${source}$`);
}

/**
 * A predicate that is true for a path matching any of `globs`. Throws a GlobError for the first
 * invalid glob.
 */
export function pathMatcher(globs) {
  const res = globs.map(compileGlob);
  return (path) => res.some((re) => re.test(String(path).replace(/^\/+/, '')));
}

/**
 * The default `lineCountExclude` list: lockfiles, generated files, vendored content and
 * snapshots.
 */
export const DEFAULT_LINE_COUNT_EXCLUDE = Object.freeze([
  // Lockfiles
  '*.lock',
  '*.lockb',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'go.sum',
  // Generated files
  '*.min.js',
  '*.min.css',
  '*.map',
  '*.generated.*',
  '**/generated/**',
  '**/dist/**',
  // Vendored content
  '**/vendor/**',
  '**/third_party/**',
  '**/node_modules/**',
  // Snapshots
  '**/__snapshots__/**',
  '*.snap',
]);
