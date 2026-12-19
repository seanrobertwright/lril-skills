---
name: feature-tracking
description: Measure which features of a desktop app (Tauri or Electron) the developer's group of people actually use. The analyse mode reads the JSONL run files people exported from the app, plus the app's TypeScript tracking plan, and writes a self-contained HTML report with each feature's adoption (people who used it out of everyone active), plus a short summary in chat. Use when the user types /feature-tracking analyse, or asks which features get used, how many people use a feature, or for a feature usage report.
---

# Feature Tracking

Find out which features of an app people use. Records live on each person's machine as JSONL,
one file per app run. People export them and send them to the developer, who drops them in the
app's inbox folder. This skill reads them against the app's **tracking plan** and reports on each
feature.

This version has one mode, `analyse`. Run it when the user types `/feature-tracking analyse` or
asks how their features are being used.

## analyse

### 1. Find the app id and the plan

- The **app id** names the app's data folder, `~/.feature-tracking/<app id>/`. It uses only
  letters, digits, `.`, `_` and `-`. Use the one the user names. If they name none, ask.
- The **tracking plan** is the TypeScript module in the app's tracking folder that exports
  `plan`. Find it in the app's repo (look for `export const plan`) and confirm the path if there
  is more than one.

### 2. Run the script

```bash
node <this skill's folder>/scripts/analyse.mjs <app id> --plan <plan file>
```

Add `--from <folder>` when the user keeps run files somewhere other than the default inbox, such
as a synced shared-drive folder. Add `--json` when you need the report model itself: stdout's
first line is then the model as JSON, and the chat summary follows it.

The script:

- needs a Node.js with TypeScript type stripping on by default (22.18 or newer, or 23.6 or newer
  on the 23 line), because it loads the plan module directly. On an older Node it stops with a
  message naming the version needed
- checks its arguments first: an empty or unsafe app id, an empty flag value, a `--from` folder or
  `--plan` file that does not exist, or an unknown flag stops the run (exit 2) with a message
  saying what is wrong
- checks the plan: every feature needs a non-empty `description`, an `added` version like
  `1.2.3`, and at least one event, and no feature or event id may contain a dot. A malformed plan
  stops the run (exit 2) with every problem listed
- reads every `.jsonl` file and every `.zip` export at any depth under the inbox,
  `~/.feature-tracking/<app id>/inbox/` by default, so exports can be dropped in as they arrive.
  Each line is one record. A zip it cannot read, or one that would unpack past the size limits
  (512 MiB per zip, and 512 MiB from all zips in one run), is named in the data notes, none of
  its records are used, and the rest is read
- skips and counts a line that does not parse or is not a valid v1 record, such as a half-written
  last line after a crash, and sets aside and counts a record whose `v` is newer than 1
- keeps one record per (`install`, `run`, `seq`), the first read, so the same export dropped twice
  or a run sent mid-way and again later counts once. A record with that key but other content is
  a conflict, counted and listed in the data notes
- lists event names the plan does not declare, with their counts, in the data notes
- takes each record's feature from the part of `name` before its first dot
  (`export.finished` belongs to `export`) and counts it as a use when the rest is one of that
  feature's declared events
- counts people by the record's `user` label when the app sets one, and by `install` otherwise,
  so one person on two machines counts once
- leaves out every record with `dev: true`, so the developer's own test clicks never count
- reads `ts` as UTC
- writes the report to `~/.feature-tracking/<app id>/reports/feature-tracking-<UTC time>.html`:
  one row per feature with its adoption, the people who used it out of everyone active, and data
  notes saying what was read, skipped, set aside, de-duplicated and excluded, and which event
  names the plan does not declare. The page has no external assets and no JavaScript, so it
  opens offline
- prints a short Markdown summary to stdout, ending with the report's path

Set `FEATURE_TRACKING_HOME` to use a data folder other than `~/.feature-tracking` (the tests do).

### 3. Pass on the summary

Give the user the summary as printed, and the report path so they can open it. If the run
stopped with exit 2, pass on its message as it is and say what to fix. Never guess numbers.

## Record format (v1)

One flat JSON object per line:

```json
{"v":1,"ts":"2026-12-18T14:03:22.418Z","seq":7,"name":"export.finished","props":{"format":"pdf","ms":412},"install":"3f2c9a1e","run":"r-8d41","app":"0.4.0","os":"windows 11","runtime":"tauri","dev":false}
```

Required: `v` (1), `ts` (ISO 8601, UTC), `seq` (a whole number, counting up within a run),
`name` (`<feature>.<event>`), `props` (an object), `install`, `run`, `app`, `os`, `runtime`
(`tauri`, `electron` or `web`) and `dev` (true or false). Optional: `user`, a label for the
person.

## Tracking plan

```ts
export const plan = {
  export: {
    description: 'Export the current document to a file',
    added: '0.4.0',
    events: {
      started: { props: { format: ['pdf', 'csv'] } },
      finished: { props: { format: ['pdf', 'csv'], ms: 'number' } },
    },
  },
} as const;
```
