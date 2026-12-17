# Shipped-Via stamp hook

Every commit made after the hook is installed carries a trailer naming the channel that made it,
so `/shipping-report` can attribute it exactly instead of inferring.

```text
Shipped-Via: archon
Shipped-Launched-From: quay
```

## Channels

`scripts/stamp-hook.mjs` runs as git's `prepare-commit-msg` hook, which stamps `git commit -m`
commits, and as its `commit-msg` hook, which stamps a message typed in the editor. It picks the
first channel that applies, in this order:

| Channel    | When                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------ |
| `factory`  | `config.json` has a `factory` matcher and the Archon workflow or pack name matches it      |
| `archon`   | the commit is made under an Archon `workspaces/` folder, or `ARCHON_NODE_EXECUTION` is set |
| `cloud`    | `CLAUDE_CODE_REMOTE` is set                                                                |
| `quay`     | `QUAY_TERMINAL_ID` is set                                                                  |
| `terminal` | none of the above                                                                          |

When `factory`, `archon` or `cloud` wins while `QUAY_TERMINAL_ID` is set, the hook also writes
`Shipped-Launched-From: quay`.

The factory matcher lives in `config.json` in the data folder (`~/.productivity/`, or
`$SHIPPING_REPORT_HOME`). Both lists hold name globs where `*` matches anything:

```json
{
  "factory": {
    "workflows": ["software-factory*"],
    "packs": ["factory"]
  }
}
```

`workflows` is checked against `ARCHON_WORKFLOW_NAME` and `packs` against `ARCHON_PACK_NAME`.
A missing, unreadable or malformed config, or a blank `SHIPPING_REPORT_HOME`, skips the factory
check. The installer rejects a blank `SHIPPING_REPORT_HOME` instead.

The report applies the same matcher to past Archon runs: a run whose workflow name or pack name
matches is a factory run, and a PR matched to one by ticket is inferred factory. Until something
matches, the dashboard shows "Software Factory: no runs yet".

## Guarantees

- A message that already has a `Shipped-Via:` trailer is left exactly as it is, so amends and
  rebases never add a second one or change the first.
- A message with no content is left alone, so git still aborts an empty commit. In an editor
  commit, `prepare-commit-msg` runs before you type and leaves the message alone; `commit-msg`
  then stamps what you typed.
- The stamp never blocks a commit. Any error leaves the message untouched and the hook exits 0.

## Installing

```sh
node scripts/install-hook.mjs --check     # say whether the hook is installed; change nothing
node scripts/install-hook.mjs --dry-run   # show what would change
node scripts/install-hook.mjs             # install
node scripts/install-hook.mjs --root ~/code --root ~/work
```

`node scripts/shipping-report.mjs install-hook` takes the same arguments and re-runs the sweep. The
skill checks with `--check` on each run, and installs only after showing the `--dry-run` output and
the user agreeing in that run; a report run never changes git config.

The installer:

1. Copies the stamp to `hooks/stamp-hook.mjs` in the data folder, so the hook does not depend on
   where this skill is installed.
2. Sets the global `init.templateDir` to `git-template/` in the data folder, so repos created or
   cloned from now on (Archon's included) get the hooks. When you already have an
   `init.templateDir`, it keeps it and adds the hooks there.
3. Sweeps existing repos under the sweep roots and adds both hooks to each. The roots are the
   `--root` folders when given, else `sweepRoots` in `config.json`, else the Archon workspaces
   (`$ARCHON_HOME/workspaces` or `~/.archon/workspaces`) and `~/Projects`. Linked worktrees are covered through the hooks folder
   they share with their main checkout.

It never sets `core.hooksPath`, because `pre-commit install` refuses to run when one is set. It
stops without changing anything when a global or system `core.hooksPath` is already set, since git
would then never run a repo's own hooks. A repo that sets its own `core.hooksPath` (husky, for
example) is skipped and reported.

A repo that already has a `prepare-commit-msg` or `commit-msg` hook keeps it: the installer
renames it to `<hook>.pre-shipping-report`, and the new hook runs it first, keeping its exit code
(so it can still stop a commit), then stamps. Running the installer again refreshes the hooks
without chaining them to themselves.

Quay sessions point `core.hooksPath` at Quay's own forwarders through command-line config. Those
forwarders run the repo's own hooks, so the stamp still runs inside Quay.
