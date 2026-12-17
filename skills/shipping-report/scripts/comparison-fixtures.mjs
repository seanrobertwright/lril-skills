/**
 * Fixtures shared by the comparison tests (analyze-comparison and render-comparison): a config
 * whose baseline is the week before Archon arrived, the two seeded events, a merged-PR builder and
 * a stamped-commit builder.
 */

export const config = { baseline: '2026-09-28', exclude: [], timeZone: 'UTC' };
export const ARCHON = { name: 'Archon adopted', date: '2026-10-09', channel: 'archon' };
export const FACTORY = { name: 'Software Factory adopted', date: null, channel: 'factory' };

let next = 1;

/** A merged PR in `acme/app` (or `extra.repo`), opened at midnight of its merge day; each call gets a new number. */
export function pr(mergedAt, extra = {}) {
  const number = next++;
  const repo = extra.repo ?? 'acme/app';
  return {
    id: `${repo}#${number}`,
    repo,
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    createdAt: mergedAt.replace(/T\d\d/, 'T00'),
    mergedAt,
    headRepo: repo,
    baseIsFork: false,
    baseParent: null,
    ...extra,
  };
}

/** PR fields for one commit stamped with `channel` by the stamp hook. */
export const stamped = (channel) => ({ commits: [{ trailers: [{ key: 'Shipped-Via', value: channel }] }] });
