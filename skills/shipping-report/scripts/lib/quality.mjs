/**
 * Quality signals over the counted PRs, so that shipping fast with poor results does not look
 * like success. Called by the analyzer; reads no files and no clock.
 *
 * Each counted PR may carry a `quality` record fetched from GitHub (see github-quality.mjs):
 *   { author, body, mergeCommit, files: [path], commitMessages: [text],
 *     reviews: [{ author, state, submittedAt }], failedChecks: [{ name, conclusion, completedAt }] }
 *
 * - Revert: a later revert that names the PR (`#N` in the same repo, `owner/repo#N`, or its GitHub
 *   URL) or the PR's merge commit (seven or more leading hex digits). A revert is either a merged
 *   PR whose title starts with "Revert" or one of whose commits says "This reverts commit", or a
 *   revert commit found on a default branch (see github-quality.mjs fetchRevertCommits). A commit
 *   that is a counted PR's merge commit, or whose message matches a commit inside a counted PR in
 *   the same repo, is left out, so a revert PR is counted once however it was merged.
 * - Follow-up: a `fix:` PR (conventional-commit title, scope and `!` allowed) in the same repo,
 *   merged after the PR and no more than FOLLOW_UP_DAYS calendar days later in the report's time
 *   zone, that touches one of the PR's files or names an issue the PR closes.
 * - Churn: review rounds are reviews submitted before the merge by anyone but the PR's author
 *   (bots such as Copilot count; pending drafts do not). Failed checks are CI check runs on the
 *   PR's commits that completed before the merge with a failing conclusion. Both are null for a
 *   PR without a `quality` record, because nothing was fetched for it.
 *
 * - Reopened: the PR closed an issue that was reopened after the merge (the analyzer's `reopened`).
 * - Human touch-ups: terminal or Quay commits on an agent-channel PR (the analyzer's
 *   `humanTouchUps`; zero for an inferred PR).
 *
 * Rates (qualityRates) are per merged PR: revertRate, followUpRate, reopenRate and touchUpsPerPr
 * over every merged PR, reviewRoundsPerPr and failedChecksPerPr over the `detailed` PRs that have
 * a quality record.
 * A rate with no PRs under it is null. PRs are grouped by the week they merged and by channel;
 * a PR whose `channel` is not one of CHANNELS counts as `local` until its channel is known.
 */

import { addDays, parseTimestamp } from './dates.mjs';
import { sameRepo } from './filters.mjs';

export const FOLLOW_UP_DAYS = 14;
export const CHANNELS = ['factory', 'archon', 'cloud', 'quay', 'terminal', 'local'];

/**
 * The rates each quality row carries, in display order. `kind` says how the value reads: `percent`
 * is a share of merged PRs, `perPr` an average per PR (see the rates notes at the top for which
 * PRs each average is over). The renderer builds its columns,
 * its validation and its formatting from this list, so a new signal is added here and in rates().
 */
export const RATE_FIELDS = [
  { key: 'revertRate', label: 'Reverted', kind: 'percent' },
  { key: 'followUpRate', label: 'Followed up', kind: 'percent' },
  { key: 'reopenRate', label: 'Closed issue reopened', kind: 'percent' },
  { key: 'reviewRoundsPerPr', label: 'Review rounds per PR', kind: 'perPr' },
  { key: 'failedChecksPerPr', label: 'Failed CI runs per PR', kind: 'perPr' },
  { key: 'touchUpsPerPr', label: 'Human touch-ups per PR', kind: 'perPr' },
];

/** The channel a stored PR is reported under. */
export function channelOf(pr) {
  return CHANNELS.includes(pr.channel) ? pr.channel : 'local';
}

const REVERT_TITLE = /^\s*revert\b/i;
const REVERT_COMMIT = /\bthis reverts commit\b/i;
const FIX_TITLE = /^\s*fix(?:\([^)]*\))?!?:/i;
const CLOSING_REF = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:([\w.-]+\/[\w.-]+)#|https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/|#)(\d+)/gi;

function textsOf(pr) {
  const q = pr.quality ?? {};
  return [pr.title ?? '', q.body ?? '', ...(q.commitMessages ?? [])].map(String);
}

function isRevert(texts) {
  return REVERT_TITLE.test(texts[0]) || texts.some((t) => REVERT_COMMIT.test(t));
}

/**
 * Every revert as `{ id, repo, ms, texts }`, oldest first: the counted PRs that are reverts and
 * the revert commits pushed straight to a branch.
 */
function revertsOf(ordered, commits) {
  const prMerges = new Set(ordered.map((p) => String(p.quality?.mergeCommit ?? '').toLowerCase()).filter(Boolean));
  const commitKey = (repo, message) => `${repo.toLowerCase()}\n${String(message).trim()}`;
  const prCommits = new Set(ordered.flatMap((p) => (p.quality?.commitMessages ?? []).map((m) => commitKey(p.repo, m))));
  const fromPrs = ordered.map((p) => ({ id: p.id, repo: p.repo, ms: p.mergedMs, texts: textsOf(p) }));
  const fromCommits = commits
    .filter((c) => !prMerges.has(String(c.sha).toLowerCase()) && !prCommits.has(commitKey(c.repo, c.message ?? '')))
    .map((c) => ({ id: c.id, repo: c.repo, ms: parseTimestamp(c.committedAt), texts: [String(c.message ?? '')] }))
    .filter((c) => c.ms !== null);
  return [...fromPrs, ...fromCommits].filter((r) => isRevert(r.texts)).sort((a, b) => a.ms - b.ms || a.id.localeCompare(b.id));
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True when any of `texts`, written in `fromRepo`, names `target` (a PR or an issue) by number or
 * GitHub URL, or names its merge commit when it has one.
 */
function mentions(texts, fromRepo, target) {
  const repo = escapeRegExp(target.repo);
  const n = target.number;
  const patterns = [new RegExp(`(?:^|[^\\w/.-])${repo}#${n}(?!\\d)`, 'i'), new RegExp(`github\\.com/${repo}/(?:pull|issues)/${n}(?!\\d)`, 'i')];
  if (sameRepo(fromRepo, target.repo)) patterns.push(new RegExp(`(?:^|[^\\w/#])#${n}(?!\\d)`));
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
  if (!sameRepo(fix.repo, pr.repo)) return false;
  if (fix.mergedDate > addDays(pr.mergedDate, FOLLOW_UP_DAYS)) return false;
  if (sharesFile(pr, fix)) return true;
  const texts = textsOf(fix);
  return closedIssues(pr).some((issue) => mentions(texts, fix.repo, issue));
}

function beforeMerge(timestamp, pr) {
  const ms = parseTimestamp(timestamp);
  return ms !== null && ms <= pr.mergedMs;
}

function reviewRounds(pr) {
  const q = pr.quality;
  if (!q) return null;
  const author = String(q.author ?? '').toLowerCase();
  return (q.reviews ?? []).filter(
    (r) => r.state !== 'PENDING' && String(r.author ?? '').toLowerCase() !== author && beforeMerge(r.submittedAt, pr),
  ).length;
}

function failedChecks(pr) {
  if (!pr.quality) return null;
  return (pr.quality.failedChecks ?? []).filter((c) => beforeMerge(c.completedAt, pr)).length;
}

/**
 * Per-PR flags for `counted` (each with repo, number, mergedMs, mergedDate, quality), given the
 * revert `commits` found on default branches (each with id, repo, sha, committedAt, message).
 * Returns a Map from PR id to `{ revertedBy, followUps, reviewRounds, failedChecks }`. revertedBy
 * holds revert PR and commit ids, oldest first; followUps holds PR ids in merge order.
 */
export function qualityFlags(counted, commits = []) {
  const ordered = [...counted].sort((a, b) => a.mergedMs - b.mergedMs || a.id.localeCompare(b.id));
  const reverts = revertsOf(ordered, commits);
  const fixes = ordered.filter((p) => FIX_TITLE.test(p.title ?? ''));
  const flags = new Map();
  for (const pr of ordered) {
    const revertedBy = reverts
      .filter((r) => r.id !== pr.id && r.ms > pr.mergedMs && mentions(r.texts, r.repo, pr))
      .map((r) => r.id);
    const followUps = fixes.filter((f) => isFollowUp(f, pr)).map((f) => f.id);
    flags.set(pr.id, { revertedBy, followUps, reviewRounds: reviewRounds(pr), failedChecks: failedChecks(pr) });
  }
  return flags;
}

function ratio(part, whole) {
  return whole === 0 ? null : part / whole;
}

function rates(rows) {
  const detailed = rows.filter((r) => r.reviewRounds !== null);
  const reverted = rows.filter((r) => r.revertedBy.length > 0).length;
  const followedUp = rows.filter((r) => r.followUps.length > 0).length;
  const reopened = rows.filter((r) => r.reopened).length;
  const humanTouchUps = rows.reduce((sum, r) => sum + (r.humanTouchUps ?? 0), 0);
  const reviewRounds = detailed.reduce((sum, r) => sum + r.reviewRounds, 0);
  const failedChecks = detailed.reduce((sum, r) => sum + r.failedChecks, 0);
  return {
    merged: rows.length,
    reverted,
    followedUp,
    revertRate: ratio(reverted, rows.length),
    followUpRate: ratio(followedUp, rows.length),
    reopened,
    reopenRate: ratio(reopened, rows.length),
    humanTouchUps,
    touchUpsPerPr: ratio(humanTouchUps, rows.length),
    detailed: detailed.length,
    reviewRounds,
    failedChecks,
    reviewRoundsPerPr: ratio(reviewRounds, detailed.length),
    failedChecksPerPr: ratio(failedChecks, detailed.length),
  };
}

/**
 * Quality rates over report rows (each with week, channel and the qualityFlags fields), for every
 * week in `weeks` (oldest first) and for every channel that has a PR, in CHANNELS order.
 */
export function qualityRates(rows, weeks) {
  return {
    followUpDays: FOLLOW_UP_DAYS,
    totals: rates(rows),
    weeks: weeks.map(({ week, start }) => ({ week, start, ...rates(rows.filter((r) => r.week === week)) })),
    channels: CHANNELS.map((channel) => ({ channel, ...rates(rows.filter((r) => r.channel === channel)) })).filter(
      (c) => c.merged > 0,
    ),
  };
}
