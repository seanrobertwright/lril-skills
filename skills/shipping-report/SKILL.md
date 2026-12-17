---
name: shipping-report
description: Measure how much the user ships. Collects their merged pull requests from every GitHub repo, stores them in ~/.productivity/, decides which channel (factory, Archon, cloud, Quay, terminal) produced each one from the Shipped-Via commit stamps or, for unstamped PRs, by inference, and produces a self-contained HTML dashboard of merged PRs per week by channel, PR time (opened to merged), the share that close a linked issue, lead time (issue opened to merged), quality signals (reverts, follow-up fixes, reopened issues, review and CI churn, human touch-ups), leverage (merged PRs per hands-on hour, tokens per merged PR, the Archon wasted-run rate and API-equivalent cost), the Archon match rate, each PR's volume (commits, lines and files changed, lockfiles and generated files left out), the commits pushed straight to a default branch without a PR (unreviewed shipping), a same-period comparison of every channel over the weeks since Archon was adopted (did Archon help?), the Software Factory channel, a limitations section, and markers for the dated events in events.yaml on every chart, plus a short summary in chat. Use when the user types /shipping-report, or asks how much they have shipped, how many PRs they merged, whether their output is going up, how often their PRs get reverted or need a fix, or for their weekly shipping numbers. Also offers, with the user's consent, to install the Shipped-Via stamp hook that makes channels exact.
---

# Shipping Report

Count delivered work, not activity. The headline is merged pull requests per week, with PR time
(opened to merged) beside it. Each PR is linked to the issues it closes: issue-closing PRs (planned
work) and PRs with no linked issue (labelled "no issue") are shown separately, and both count as
shipped. Issue-closing PRs also get a lead time, from the earliest linked issue opened to the PR
merged, and a PR whose closed issue was reopened after it merged is flagged. Lines of code and
commit counts are never a headline: they grow with how verbose an agent is, not with what shipped.
They appear only as supporting detail per PR, with lockfiles, generated files, vendored content and
snapshots left out. Commits pushed straight to a default branch, with no PR, are shown apart as
unreviewed shipping and change no PR number.

One script does the work. You run it, read its output, and pass the summary on.

## 1. Check `gh`

Run `gh auth status`. If `gh` is missing or not signed in, say so in one sentence, tell the user to
run `! gh auth login`, and stop. Never guess numbers.

## 2. Check the stamp hook

The Shipped-Via stamp hook (see [HOOK.md](HOOK.md)) makes each new commit say which channel made
it. Check whether it is installed; this changes nothing:

```bash
node <this skill's folder>/scripts/shipping-report.mjs install-hook --check
```

If it prints `Stamp hook: installed`, go to step 3. If it prints `Stamp hook: not installed`,
offer it once in this conversation:

1. Run the dry run, which changes nothing and lists every change the install would make (the
   global `init.templateDir`, the template hooks, and each repo the sweep would touch):

   ```bash
   node <this skill's folder>/scripts/shipping-report.mjs install-hook --dry-run
   ```

2. Show the user that output as it is, say that installing sets the global git config key
   `init.templateDir` and adds `prepare-commit-msg` and `commit-msg` hooks to those repos, and ask
   whether to install.
3. Only when the user agrees in this run, install:

   ```bash
   node <this skill's folder>/scripts/shipping-report.mjs install-hook
   ```

   and pass on what it printed. If the user declines or does not answer, change nothing and go on
   to step 3.

Never run `install-hook` without `--check` or `--dry-run` unless the user agreed in this run. The
report itself never touches git config or hooks.

When the user asks to re-run the sweep later (for repos cloned outside the template path, say),
run the same `install-hook` subcommand, with `--root <folder>` for each folder to sweep if they
name any. Show the `--dry-run` output and ask first, as above.

## 3. Run the report

```bash
node <this skill's folder>/scripts/shipping-report.mjs
```

The script:

- creates `~/.productivity/config.json` with defaults on the first run and says so on stderr
- creates `~/.productivity/events.yaml` on the first run, seeded with Archon adoption (2026-10-09)
  and an undated Software Factory entry, and says so on stderr. It is read before any search, so a
  malformed entry stops the run (exit 2) before GitHub is called; see [Events](#events)
- searches GitHub for merged PRs the signed-in user authored, in any repo, one calendar month per
  search, widened by a day at each end because GitHub's dates are UTC (a month over GitHub's
  1,000-result cap is split further). The first run searches from the baseline date; later runs
  search only from the date the last run reached, kept in `~/.productivity/cursors.json`
- reads the issues each PR closes (GitHub's closing-issue links, up to 25 per PR), with when each
  issue was opened and last reopened
- drops PRs in repos on the exclude list, and fork syncs (a fork merged into itself, or its
  upstream merged into it)
- reads the quality detail of each new PR (one GitHub call per PR): body, merge commit, files,
  commit messages, reviews and failed CI check runs. A PR whose detail cannot be read is named on
  stderr and reported without it
- reads the volume of each stored PR that has none yet (one GitHub call per PR, so PRs stored
  before volume was collected get theirs too): commits, lines added and deleted, files changed, and
  every changed file with its own line counts (one more call per further 100 files). A PR GitHub
  cannot answer for is named on stderr and tried again next run
- reads the default-branch history of each repo the user owns (forks and organisation repos left
  out) that was pushed since the last run, and keeps the user's commits that no merged PR carries:
  the direct pushes. If that read fails, the reason goes to stderr and the pushes stored before
  are used
- searches GitHub's commit search once for the user's revert commits ("This reverts commit") in
  the same date range, so a revert pushed straight to a default branch is seen. If that search
  fails, the reason goes to stderr and the revert commits stored before are used
- stores the PRs in `~/.productivity/prs.jsonl` after each month, the revert commits in
  `~/.productivity/revert-commits.jsonl` and the direct pushes in
  `~/.productivity/direct-pushes.jsonl`, writing to a temporary file and renaming it, so a run
  that is interrupted keeps what it fetched and never leaves a broken file
- waits and retries when GitHub rate-limits a call, for as long as the limit headers say, and says
  so on stderr
- reads Archon's run history (`archon workflow runs --all --json`) and the Claude Code sessions
  (`~/.claude/projects/`, or `$CLAUDE_CONFIG_DIR/projects/`), on every run, offline included.
  Archon lists runs only from inside a git checkout, so run the script from one. If Archon cannot
  be read, the report still runs and says why. Every session file is read whole, so this step
  takes a few seconds per gigabyte of sessions.
- infers each PR's channel, by the first rule that applies: a completed factory run (an Archon run
  the factory matcher in `config.json` matches) in the PR's repo whose ticket the PR closes or
  names in a `feat/issue-N` branch (factory); a completed Archon implement run in
  the PR's repo whose ticket the PR closes (`Closes #N`) or names in a `feat/issue-N` branch; a
  Claude Code session in an Archon worktree of the repo on the PR's head branch; a
  `Claude-Session: claude.ai/code/...` commit trailer (cloud); otherwise local (terminal or
  Quay, which past work cannot tell apart). These channels are labelled inferred.
- takes the channel of a PR whose commits carry `Shipped-Via:` trailers from those stamps
  instead: the highest-priority channel among its commits (factory > archon > cloud > quay >
  terminal), labelled stamped, with where it was launched from (`Shipped-Launched-From:`). Each
  terminal or Quay commit on a factory, archon or cloud PR counts as a human touch-up. The
  dashboard and the summary give every channel figure's stamped and inferred split.
- writes a dashboard to `~/.productivity/reports/shipping-report-<UTC time>.html`
- prints the chat summary to stdout

The first run is the slow one: it searches every month since the baseline (the search reads each
PR's commits too), reads every PR's quality detail and volume (two calls per PR), and may sit out a rate limit. Later runs fetch only what is new.
If a run stops partway, run it again; it resumes where it stopped. Add `--offline` to report from
the stored PRs without searching GitHub.

| Exit code | Meaning | What you do |
|---|---|---|
| 0 | Done | Go to step 4. |
| 2 | Bad config, bad `events.yaml` or bad argument | Show the user stderr as it is. It names each key or entry and its problem. Offer to fix `config.json` or `events.yaml`, then run again. |
| 1 | Anything else (`gh` failed, still rate limited after ten retries, network) | Show the error in one sentence and stop. Running again later resumes from where it stopped. |

## 4. Report back

Paste the summary from stdout into chat as it is, then open the dashboard for the user (`start ""
"<path>"` on Windows, `open` on macOS, `xdg-open` on Linux). If the run created the config, say
which defaults it used and how to change them (below).

Do not add numbers of your own. Everything the user sees comes from the script.

## Quality signals

The dashboard's Quality section shows these per channel and per week, so that shipping fast with
poor results does not look like success:

- **Reverted**: share of merged PRs that a later revert names by PR number, URL or merge commit.
  A revert is a merged PR whose title starts with "Revert" or whose commit says "This reverts
  commit", or a revert commit on a default branch. GitHub's commit search covers default branches
  only, so a revert commit on another branch counts only once it arrives in a merged PR.
- **Followed up**: share of merged PRs that a `fix:` PR in the same repo, merged within 14 days,
  touches the same files as, or names an issue the PR closes. The latest 14 days are not final.
- **Closed issue reopened**: share of merged PRs that close an issue reopened after the merge.
- **Review rounds per PR** and **failed CI runs per PR**: reviews by anyone but the author, and
  failing check runs, before the merge.
- **Human touch-ups per PR**: terminal or Quay commits on a factory, archon or cloud PR, averaged
  over every merged PR. Only stamped PRs can have them.

Until a PR's channel is known it is counted as `local`.

## Volume and unreviewed shipping

- **Volume** is supporting detail in the PR table: commits, lines added, lines deleted and files
  changed. Files matching the `lineCountExclude` globs are left out of the line and file counts.
  Every changed file is read, page by page, so a match anywhere in a large PR is left out.
- **Unreviewed shipping** is its own section: commits the user authored on the default branch of a
  repo they own that no merged PR carries, per week and per repo. They are not counted in merged
  PRs, channels, quality or any other PR number, and a counted PR's merge commit is never taken
  for one. Repos on the exclude list are left out here too.

## Leverage and cost

The dashboard's Leverage and cost section shows, per channel, merged PRs per hands-on hour and
tokens per merged PR:

- **Hands-on hours** come from the timestamps of interactive Claude Code sessions: user and
  assistant entries that are not subagents and not driven through the SDK. Timestamps from all
  sessions are pooled, so two sessions open at once count once, and joined into one session while
  the gap stays under 30 minutes. Sessions in Archon worktree paths are machine time and add no
  hours. Hours are not split by channel, so each channel's PRs are set against all hands-on hours.
- **Tokens** come only from Archon run metadata (input plus output), so only the archon channel
  has them, and the factory channel once a run matches the factory matcher (its runs' tokens go
  to factory, the rest to archon). Every Archon run in range counts, cancelled and failed ones included, so tokens per
  merged archon PR carry the waste. The all-channels tokens per merged PR is shown only when every
  merged PR is in a channel with a token record, so unknown cost is never counted as zero.
- **Wasted-run rate**: cancelled plus failed Archon runs over the runs that ended.
- **Dollar figures** are Archon's own per-run cost and are always labelled "API-equivalent": what
  the API would have charged, not what was paid.

Every week also gets its hands-on hours, merged PRs per hands-on hour, and tokens per merged
archon PR (and per merged factory PR, once a factory run matches), charted beside the weekly
quality rates.

## Did Archon help?

The dashboard's "Did Archon help?" section measures every channel over the same weeks: the whole
ISO weeks that start on or after the Archon adoption date (the `archon` entry in `events.yaml`).
The week Archon arrived in is left out, because part of it came before. Each channel gets merged
PRs and merged PRs per week, PR time, lead time, issue-closing share, the quality rates, merged
PRs per hands-on hour and tokens per merged PR. The chat summary gives each channel's merged PRs
a week over those weeks.

The **Software Factory** section reads "Software Factory: no runs yet" until an Archon run in
range matches the factory matcher on its workflow or pack name, or a PR is stamped factory. Then
it shows the factory runs and merged PRs, and the factory channel appears in every table.

The **Limitations** section says what the numbers cannot tell: past channels are inferred (with
how many PRs are), past Quay work cannot be told apart from plain-terminal work, Archon history
starts on the adoption date, and the Archon match rate.

## Events

`~/.productivity/events.yaml` lists moments to relate the numbers to, such as adopting Archon,
first using Quay or switching models. Each dated entry is a marker on every chart; an entry with
an empty date shows nowhere until it is given one.

```yaml
- name: Archon adopted
  date: 2026-10-09
  channel: archon
- name: Software Factory adopted
  date:
  channel: factory
```

`name` is required. `date` is `YYYY-MM-DD`, or empty. `channel` (optional) says the entry marks
that channel's adoption; one entry per channel, and the `archon` entry's date is where the
comparison starts. A line that is not `key: value`, a missing name, an unknown key, a malformed
date or an unknown channel stops the run with exit 2 and a message naming the entry.

## Settings

`~/.productivity/config.json` holds these keys. Any other key stops the run.

| Key | Default | Meaning |
|---|---|---|
| `baseline` | `"2026-01-01"` | First day to count, `YYYY-MM-DD`. The charts start here, or at the first merged PR if that is later. |
| `exclude` | `[]` | Repos to leave out of every number, as `"owner/repo"`. Case does not matter. |
| `timeZone` | the system zone on first run | IANA zone such as `"America/New_York"`. Weeks are ISO weeks (Monday start) of the merge date in this zone. |
| `factory` | not set | Optional. The Software Factory matcher, used by the stamp hook and by the report for past Archon runs: `{ "workflows": [...], "packs": [...] }`, lists of name globs. See [HOOK.md](HOOK.md). |
| `lineCountExclude` | lockfile, generated, vendored and snapshot globs | Optional. Path globs left out of PR line and file counts, replacing the defaults: `*.lock`, `*.lockb`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `go.sum`, `*.min.js`, `*.min.css`, `*.map`, `*.generated.*`, `**/generated/**`, `**/dist/**`, `**/vendor/**`, `**/third_party/**`, `**/node_modules/**`, `**/__snapshots__/**`, `*.snap`. A glob with no `/` matches a file name in any folder; one with a `/` matches from the repo root. `*`, `?`, `**`, `[abc]` and `{a,b}` work; an invalid glob stops the run naming it. |
| `sweepRoots` | not set | Optional. Folders the hook installer sweeps for existing repos. See [HOOK.md](HOOK.md). |

Set `SHIPPING_REPORT_HOME` to keep the data somewhere other than `~/.productivity/`. All data stays
outside every repo, so personal metrics are never committed.
