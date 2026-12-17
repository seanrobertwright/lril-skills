/**
 * Quality signals over the counted PRs, so that shipping fast with poor results does not look
 * like success. Called by the analyzer; reads no files and no clock.
 *
 * Each counted PR may carry a `quality` record fetched from GitHub (see github-quality.mjs):
 *   { author, body, mergeCommit, files: [path], commitMessages: [text],
 *     reviews: [{ author, state, submittedAt }], failedChecks: [{ name, conclusion, completedAt }] }
 *
 * - Revert: a later-merged PR that is a revert (its title starts with "Revert", or one of its
 *   commits says "This reverts commit") and that names the PR (`#N` in the same repo,
 *   `owner/repo#N`, or the PR's URL) or the PR's merge commit (seven or more leading hex digits).
 */

const REVERT_TITLE = /^\s*revert\b/i;
const REVERT_COMMIT = /\bthis reverts commit\b/i;

function textsOf(pr) {
  const q = pr.quality ?? {};
  return [pr.title ?? '', q.body ?? '', ...(q.commitMessages ?? [])].map(String);
}

function isRevert(pr) {
  const texts = textsOf(pr);
  return REVERT_TITLE.test(texts[0]) || texts.some((t) => REVERT_COMMIT.test(t));
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when any of `texts`, written in `fromRepo`, names `target` by number, URL or merge commit. */
function names(texts, fromRepo, target) {
  const repo = escapeRegExp(target.repo);
  const n = target.number;
  const patterns = [new RegExp(`(?:^|[^\\w/.-])${repo}#${n}(?!\\d)`, 'i'), new RegExp(`github\\.com/${repo}/pull/${n}(?!\\d)`, 'i')];
  if (fromRepo.toLowerCase() === target.repo.toLowerCase()) patterns.push(new RegExp(`(?:^|[^\\w/#])#${n}(?!\\d)`));
  if (texts.some((t) => patterns.some((p) => p.test(t)))) return true;
  const oid = String(target.quality?.mergeCommit ?? '').toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(oid)) return false;
  return texts.some((t) => (t.toLowerCase().match(/\b[0-9a-f]{7,40}\b/g) ?? []).some((hex) => oid.startsWith(hex)));
}

/**
 * Per-PR flags for `counted` (each with repo, number, mergedMs, quality). Returns a Map from PR id
 * to `{ revertedBy }`, ids in merge order.
 */
export function qualityFlags(counted) {
  const ordered = [...counted].sort((a, b) => a.mergedMs - b.mergedMs || a.id.localeCompare(b.id));
  const reverts = ordered.filter(isRevert);
  const flags = new Map();
  for (const pr of ordered) {
    const revertedBy = reverts
      .filter((r) => r.id !== pr.id && r.mergedMs > pr.mergedMs && names(textsOf(r), r.repo, pr))
      .map((r) => r.id);
    flags.set(pr.id, { revertedBy });
  }
  return flags;
}
