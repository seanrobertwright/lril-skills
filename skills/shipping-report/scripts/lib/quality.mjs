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
 *   `owner/repo#N`, or its GitHub URL) or the PR's merge commit (seven or more leading hex digits).
 * - Follow-up: a `fix:` PR (conventional-commit title, scope and `!` allowed) in the same repo,
 *   merged after the PR and no more than FOLLOW_UP_DAYS calendar days later in the report's time
 *   zone, that touches one of the PR's files or names an issue the PR closes.
 */

import { addDays } from './dates.mjs';

export const FOLLOW_UP_DAYS = 14;

const REVERT_TITLE = /^\s*revert\b/i;
const REVERT_COMMIT = /\bthis reverts commit\b/i;
const FIX_TITLE = /^\s*fix(?:\([^)]*\))?!?:/i;
const CLOSING_REF = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:([\w.-]+\/[\w.-]+)#|https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/|#)(\d+)/gi;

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

/**
 * True when any of `texts`, written in `fromRepo`, names `target` (a PR or an issue) by number or
 * GitHub URL, or names its merge commit when it has one.
 */
function names(texts, fromRepo, target) {
  const repo = escapeRegExp(target.repo);
  const n = target.number;
  const patterns = [new RegExp(`(?:^|[^\\w/.-])${repo}#${n}(?!\\d)`, 'i'), new RegExp(`github\\.com/${repo}/(?:pull|issues)/${n}(?!\\d)`, 'i')];
  if (fromRepo.toLowerCase() === target.repo.toLowerCase()) patterns.push(new RegExp(`(?:^|[^\\w/#])#${n}(?!\\d)`));
  if (texts.some((t) => patterns.some((p) => p.test(t)))) return true;
  const oid = String(target.quality?.mergeCommit ?? '').toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(oid)) return false;
  return texts.some((t) => (t.toLowerCase().match(/\b[0-9a-f]{7,40}\b/g) ?? []).some((hex) => oid.startsWith(hex)));
}

/** Issues a PR closes, as `{ repo, number }`, read from closing keywords in its title and body. */
function closedIssues(pr) {
  const text = `${pr.title ?? ''}\n${pr.quality?.body ?? ''}`;
  return [...text.matchAll(CLOSING_REF)].map((m) => ({ repo: m[1] ?? m[2] ?? pr.repo, number: Number(m[3]) }));
}

function sharesFile(a, b) {
  const files = new Set(a.quality?.files ?? []);
  return (b.quality?.files ?? []).some((f) => files.has(f));
}

function isFollowUp(fix, pr) {
  if (fix.id === pr.id || fix.mergedMs <= pr.mergedMs) return false;
  if (fix.repo.toLowerCase() !== pr.repo.toLowerCase()) return false;
  if (fix.mergedDate > addDays(pr.mergedDate, FOLLOW_UP_DAYS)) return false;
  if (sharesFile(pr, fix)) return true;
  const texts = textsOf(fix);
  return closedIssues(pr).some((issue) => names(texts, fix.repo, issue));
}

/**
 * Per-PR flags for `counted` (each with repo, number, mergedMs, mergedDate, quality). Returns a Map from PR id
 * to `{ revertedBy, followUps }`, ids in merge order.
 */
export function qualityFlags(counted) {
  const ordered = [...counted].sort((a, b) => a.mergedMs - b.mergedMs || a.id.localeCompare(b.id));
  const reverts = ordered.filter(isRevert);
  const fixes = ordered.filter((p) => FIX_TITLE.test(p.title ?? ''));
  const flags = new Map();
  for (const pr of ordered) {
    const revertedBy = reverts
      .filter((r) => r.id !== pr.id && r.mergedMs > pr.mergedMs && names(textsOf(r), r.repo, pr))
      .map((r) => r.id);
    const followUps = fixes.filter((f) => isFollowUp(f, pr)).map((f) => f.id);
    flags.set(pr.id, { revertedBy, followUps });
  }
  return flags;
}
