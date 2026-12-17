---
name: shipping-report
description: Measure how much the user ships. Collects their merged pull requests from every GitHub repo, stores them in ~/.productivity/, infers which channel (Archon, cloud, or local terminal-or-Quay) produced each one, and produces a self-contained HTML dashboard of merged PRs per week by channel, PR time (opened to merged), the share that close a linked issue, lead time (issue opened to merged) and the Archon match rate, plus a short summary in chat. Use when the user types /shipping-report, or asks how much they have shipped, how many PRs they merged, whether their output is going up, or for their weekly shipping numbers.
---

# Shipping Report

Count delivered work, not activity. The headline is merged pull requests per week, with PR time
(opened to merged) beside it. Each PR is linked to the issues it closes: issue-closing PRs (planned
work) and PRs with no linked issue (labelled "no issue") are shown separately, and both count as
shipped. Issue-closing PRs also get a lead time, from the earliest linked issue opened to the PR
merged, and a PR whose closed issue was reopened after it merged is flagged. Lines of code and
commit counts are left out on purpose: they grow with how verbose an agent is, not with what
shipped.

One script does the work. You run it, read its output, and pass the summary on.

## 1. Check `gh`

Run `gh auth status`. If `gh` is missing or not signed in, say so in one sentence, tell the user to
run `! gh auth login`, and stop. Never guess numbers.

## 2. Run the report

```bash
node <this skill's folder>/scripts/shipping-report.mjs
```

The script:

- creates `~/.productivity/config.json` with defaults on the first run and says so on stderr
- searches GitHub for merged PRs the signed-in user authored, in any repo, one calendar month per
  search from the baseline date to today, widened by a day at each end because GitHub's dates are
  UTC (a month over GitHub's 1,000-result cap is split further)
- reads the issues each PR closes (GitHub's closing-issue links, up to 25 per PR), with when each
  issue was opened and last reopened
- drops PRs in repos on the exclude list, and fork syncs (a fork merged into itself, or its
  upstream merged into it)
- stores the PRs in `~/.productivity/prs.jsonl`
- reads Archon's run history (`archon workflow runs --all --json`) and the Claude Code sessions
  that ran in Archon worktrees (`~/.claude/projects/`, or `$CLAUDE_CONFIG_DIR/projects/`), on
  every run, offline included. Archon lists runs only from inside a git checkout, so run the
  script from one. If Archon cannot be read, the report still runs and says why.
- infers each PR's channel, by the first rule that applies: a completed Archon implement run in
  the PR's repo whose ticket the PR closes (`Closes #N`) or names in a `feat/issue-N` branch; a
  Claude Code session in an Archon worktree of the repo on the PR's head branch; a
  `Claude-Session: claude.ai/code/...` commit trailer (cloud); otherwise local (terminal or
  Quay, which past work cannot tell apart). Every channel is labelled inferred.
- writes a dashboard to `~/.productivity/reports/shipping-report-<UTC time>.html`
- prints the chat summary to stdout

A search reads each PR's commits too, so a year of PRs can take several minutes. Add `--offline` to report from the stored PRs
without searching GitHub.

| Exit code | Meaning | What you do |
|---|---|---|
| 0 | Done | Go to step 3. |
| 2 | Bad config or bad argument | Show the user stderr as it is. It names each key and its problem. Offer to fix `config.json`, then run again. |
| 1 | Anything else (`gh` failed, rate limit, network) | Show the error in one sentence and stop. |

## 3. Report back

Paste the summary from stdout into chat as it is, then open the dashboard for the user (`start ""
"<path>"` on Windows, `open` on macOS, `xdg-open` on Linux). If the run created the config, say
which defaults it used and how to change them (below).

Do not add numbers of your own. Everything the user sees comes from the script.

## Settings

`~/.productivity/config.json` holds these keys. Any other key stops the run.

| Key | Default | Meaning |
|---|---|---|
| `baseline` | `"2026-01-01"` | First day to count, `YYYY-MM-DD`. The charts start here, or at the first merged PR if that is later. |
| `exclude` | `[]` | Repos to leave out of every number, as `"owner/repo"`. Case does not matter. |
| `timeZone` | the system zone on first run | IANA zone such as `"America/New_York"`. Weeks are ISO weeks (Monday start) of the merge date in this zone. |
| `factory` | not set | Optional. The Software Factory matcher used by the stamp hook: `{ "workflows": [...], "packs": [...] }`, lists of name globs. See [HOOK.md](HOOK.md). |
| `sweepRoots` | not set | Optional. Folders the hook installer sweeps for existing repos. See [HOOK.md](HOOK.md). |

Set `SHIPPING_REPORT_HOME` to keep the data somewhere other than `~/.productivity/`. All data stays
outside every repo, so personal metrics are never committed.
