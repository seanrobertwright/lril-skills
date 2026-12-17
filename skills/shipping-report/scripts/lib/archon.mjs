/**
 * The Archon reader: Archon's run history from `archon workflow runs --all --json`, as
 * normalised run records.
 *
 *   { id, repo, workflow, pack, status, outcome, ticket, startedAt, finishedAt,
 *     tokens: { input, output, cacheRead, cacheWrite } | null, costUsd }
 *
 * `repo` is Archon's codebase name (`owner/repo`), or null. `pack` is the name of the workflow
 * pack the run was dispatched from (`metadata.dispatch.pack`), or null; the factory matcher
 * (factory.mjs) checks it. `ticket` is the issue number the run
 * was given: the `ticket` input when it names one, else the first "issue #N" (or a leading
 * "Implement #N") in the run's message, because most runs carry the issue only in the message.
 * Timestamps are kept as given when the date helper can parse them, and null otherwise.
 * `costUsd` is Archon's own API-equivalent figure, not real spend.
 *
 * `run(args)` runs `archon` with an argument list and returns stdout; tests inject a fake.
 */

import { execFileSync } from 'node:child_process';

import { parseTimestamp } from './dates.mjs';

/** Far above any real history; Archon's default limit is 20 rows. */
export const RUN_LIMIT = 1_000_000;

/** Archon could not be read: not installed, not in a registered project, or bad output. */
export class ArchonUnavailable extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArchonUnavailable';
  }
}

/** Runs `archon` in `cwd`. Archon lists runs only from inside a git checkout it knows. */
export function archonRunner(cwd) {
  return (args) => {
    try {
      return execFileSync('archon', args, {
        cwd,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      if (err.code === 'ENOENT') throw new ArchonUnavailable('the archon command is not installed');
      let detail = String(err.stderr ?? '').trim();
      try {
        detail = JSON.parse(err.stdout).error ?? detail;
      } catch {
        // stdout was not Archon's JSON error; keep stderr.
      }
      throw new ArchonUnavailable(`archon workflow runs failed: ${(detail || err.message).split('\n')[0]}`);
    }
  };
}

const WORKTREE_RE = /\/\.archon[^/]*\/workspaces\/([^/]+)\/([^/]+)\/worktrees\/./i;

/**
 * The repo (`owner/repo`) of an Archon worktree path such as
 * `~/.archon/workspaces/<owner>/<repo>/worktrees/<branch>`, or null for any other path.
 * Windows and POSIX separators both work.
 */
export function archonWorktreeRepo(cwd) {
  if (typeof cwd !== 'string') return null;
  const match = WORKTREE_RE.exec(cwd.replaceAll('\\', '/'));
  return match ? `${match[1]}/${match[2]}` : null;
}

function issueNumber(text) {
  const n = Number(text);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The issue number in a `ticket` input: `12`, `#12`, `owner/repo#12` or an issue URL. */
function ticketFromInput(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  const match = /^(?:[\w.-]+\/[\w.-]+)?#?(\d+)$/.exec(text) ?? /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/issues\/(\d+)\/?$/.exec(text);
  return match ? issueNumber(match[1]) : null;
}

function ticketFromMessage(message) {
  if (typeof message !== 'string') return null;
  const match = /\bissues?\s+#(\d+)/i.exec(message) ?? /^\s*[A-Za-z]+\s+#(\d+)/.exec(message);
  return match ? issueNumber(match[1]) : null;
}

/** A finite number of zero or more, or null for anything else. */
function nonNegativeOrNull(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** The timestamp string unchanged when the date helper can parse it, otherwise null. */
function parsableTimestampOrNull(value) {
  return parseTimestamp(value) === null ? null : value;
}

function toRecord(raw) {
  const meta = raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {};
  const input = nonNegativeOrNull(meta.total_tokens_in);
  const output = nonNegativeOrNull(meta.total_tokens_out);
  return {
    id: String(raw.id),
    repo: typeof raw.codebase_name === 'string' && raw.codebase_name.includes('/') ? raw.codebase_name : null,
    workflow: String(raw.workflow_name ?? ''),
    pack: typeof meta.dispatch?.pack === 'string' && meta.dispatch.pack.trim() !== '' ? meta.dispatch.pack : null,
    status: String(raw.status ?? ''),
    outcome: typeof raw.outcome === 'string' ? raw.outcome : null,
    ticket: ticketFromInput(meta.inputs?.ticket) ?? ticketFromMessage(raw.user_message),
    startedAt: parsableTimestampOrNull(raw.started_at),
    finishedAt: parsableTimestampOrNull(raw.completed_at),
    tokens:
      input === null && output === null
        ? null
        : {
            input: input ?? 0,
            output: output ?? 0,
            cacheRead: nonNegativeOrNull(meta.total_cache_read_tokens) ?? 0,
            cacheWrite: nonNegativeOrNull(meta.total_cache_write_tokens) ?? 0,
          },
    costUsd: nonNegativeOrNull(meta.total_cost_usd),
  };
}

/** Every Archon run across all projects, newest first as Archon lists them. */
export function readArchonRuns({ run = archonRunner(process.cwd()) } = {}) {
  const stdout = run(['workflow', 'runs', '--all', '--json', '--limit', String(RUN_LIMIT)]);
  let body;
  try {
    body = JSON.parse(stdout);
  } catch (err) {
    throw new ArchonUnavailable(`archon printed something other than JSON (${err.message})`);
  }
  if (body?.ok === false) throw new ArchonUnavailable(`archon workflow runs failed: ${String(body.error).split('\n')[0]}`);
  if (!Array.isArray(body?.runs)) throw new ArchonUnavailable('archon output has no runs list');
  if (Number.isInteger(body.total) && body.runs.length < body.total) {
    throw new ArchonUnavailable(`archon listed ${body.runs.length} of ${body.total} runs`);
  }
  return body.runs.filter((r) => r && typeof r === 'object' && r.id != null).map(toRecord);
}
