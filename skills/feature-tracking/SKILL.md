---
name: feature-tracking
description: Measure which features of a desktop app (Tauri or Electron) the developer's group of people actually use. The analyse mode reads the JSONL run files people exported from the app, plus the app's TypeScript tracking plan, and writes a self-contained HTML report with each feature's adoption, retention, frequency and completion, and a keep, improve, cut or not-enough-data verdict that says when it is only leaning, plus a short summary in chat. The setup mode copies the event logger and an empty tracking plan into an Electron app, or upgrades an old copy with the user's consent. Use when the user types /feature-tracking setup or /feature-tracking analyse, asks to add usage tracking to their app, or asks which features get used, whether to keep or cut a feature, or for a feature usage report.
---

# Feature Tracking

Find out which features of an app people use. Records live on each person's machine as JSONL,
one file per app run. People export them and send them to the developer, who drops them in the
app's inbox folder. This skill reads them against the app's **tracking plan** and reports on each
feature.

This version has two modes. Run [`setup`](#setup) when the user types `/feature-tracking setup`
or asks to add usage tracking to their app. Run `analyse` when the user types
`/feature-tracking analyse` or asks how their features are being used.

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
as a synced shared-drive folder. The report covers the trailing 8 ISO weeks up to today (UTC);
`--window <weeks>` (a whole number from 1 to 104) changes the length, and `--until <YYYY-MM-DD>`
ends the window on another day, such as to re-run an old report. A window shorter than 15 days
can never give a verdict, since a feature needs 14 days of exposure; the report and the summary
then say so. Add `--json` when you need the report model itself: stdout's
first line is then the model as JSON, and the chat summary follows it.

The script:

- needs a Node.js with TypeScript type stripping on by default (22.18 or newer, or 23.6 or newer
  on the 23 line), because it loads the plan module directly. On an older Node it stops with a
  message naming the version needed
- checks its arguments first: an empty or unsafe app id, an empty flag value, a `--window` that is
  not a whole number of weeks from 1 to 104, an `--until` that is not a real `YYYY-MM-DD` date in 1970 or later, a
  `--from` folder or `--plan` file that does not exist, or an unknown flag stops the run (exit 2)
  with a message saying what is wrong
- checks the plan: every feature needs a non-empty `description`, an `added` version like
  `1.2.3`, and at least one event, and no feature or event id may contain a dot. The optional
  `success`, `formerly`, `retired` and `props` are checked too (see
  [Tracking plan](#tracking-plan)). A malformed plan stops the run (exit 2) with every problem
  listed
- reads every `.jsonl` file and every `.zip` export at any depth under the inbox,
  `~/.feature-tracking/<app id>/inbox/` by default, so exports can be dropped in as they arrive.
  Each line is one record. A zip it cannot read, or one that would unpack past the size limits
  (256 MiB per entry, 512 MiB per zip, and 512 MiB from all zips in one run), any file in the
  inbox larger than 256 MiB, or a subfolder it cannot open is named in the data notes, none of
  its records are used, and the rest is read
- skips and counts a line that does not parse or is not a valid v1 record, such as a half-written
  last line after a crash
- keeps one record per (`install`, `run`, `seq`), the first read, so the same export dropped twice
  or a run sent mid-way and again later counts once. A record with that key but other content is
  a conflict, counted and listed in the data notes. A record whose `v` is newer than 1 is set
  aside and counted once however many times the same line is read, and none of its other fields
  are used
- takes each record's feature from the part of `name` before its first dot
  (`export.finished` belongs to `export`), after reading old names as their current ones through
  the plan's `formerly` aliases, whatever app version sent the record
- counts people by the record's `user` label when the app sets one, and by `install` otherwise,
  so one person on two machines counts once
- leaves out every record with `dev: true`, so the developer's own test clicks never count, and
  every record outside the window
- reads `ts` as UTC, and groups records into ISO weeks. A `ts` before 1970-01-01T00:00Z (after
  its offset) makes the record invalid
- measures each feature (see [Measures and verdicts](#measures-and-verdicts))
- writes the report to `~/.feature-tracking/<app id>/reports/feature-tracking-<UTC time>.html`:
  a header (app, window, people and installs, distinct records kept and the run files they came
  from, and that dev builds are excluded), a legend, then one row per feature with its tier,
  eligible people and days of exposure. Each rate is a small chart on a 0–100% scale: a dot for
  the value, a translucent bar for its 90% range and a black tick at its bar, coloured green
  (clearly meets), amber (borderline) or red (clearly misses), with an accessible label and its
  counts under it, counts first when fewer than 20 people are eligible ("7 of 9 · 78%").
  Frequency is the median uses per active week, coloured by state, with its bar. A cell reads
  "not judged" when the measure has no bar (frequency for the occasional tier, or completion
  without a start and finish) and "no adopters" when nobody used the feature. Completion counts
  finishes capped at starts and says when more were recorded. The verdict pill comes with its
  reasons: a firm verdict's pill is solid; a leaning one is dashed, reads "Leaning …" and names
  the borderline measures it rests on. Retired features are not in the table: a "Retired" list
  after it gives each one's last measured numbers, with no verdict. Data notes come last. The
  page has no external assets and no JavaScript, so it opens offline. The data notes say what
  was read, skipped, set aside, de-duplicated and excluded across everything read, whatever its
  date, and list the event names the plan does not declare, with their counts, among the non-dev
  records in the window (an old name the plan lists in a `formerly`, and an event of a retired
  feature, is never listed there), and say why counts come first for small groups
- reads the hand-kept notes file `~/.feature-tracking/<app id>/notes.md`, when there is one (see
  [Qualitative notes](#qualitative-notes)), and shows each feature's notes under its verdict
  reasons. Notes never change a measure or a verdict
- prints a short Markdown summary to stdout, ending with the report's path

Set `FEATURE_TRACKING_HOME` to use a data folder other than `~/.feature-tracking` (the tests do).

### 3. Pass on the summary

Give the user the summary as printed, and the report path so they can open it. Say which
verdicts are only leaning, and never present a leaning verdict or "not enough data" as settled. If the run
stopped with exit 2, pass on its message as it is and say what to fix. Never guess numbers.

## Measures and verdicts

A person is **eligible** for a feature from their first record in the window on an app version at
or above the feature's `added` (compared by the leading `major.minor.patch`). Only those
qualifying records count toward the feature, so people still on older versions are not counted
as non-adopters. A feature's **exposure** is the whole days from its first qualifying record to
the last record in the window.

A **use** is a qualifying record naming one of the feature's `success.use` events, or any of its
events when `use` is omitted.

- **Adoption:** eligible people with a use.
- **Retention:** adopters with uses in two or more ISO weeks.
- **Frequency:** the median, over adopters, of uses per ISO week in which they were active.
- **Completion:** `success.finish` events out of `success.start` events (finishes capped at
  starts), only when both are named.

Bars come from the tier in `success.expect`, and any one can be overridden per feature:

| Tier | Adoption | Retention | Frequency (uses per active week) |
|---|---|---|---|
| core | 70% | 60% | 3 |
| regular (default) | 40% | 40% | 1 |
| occasional | 20% | 25% | not judged |

Completion's bar is 70% for every tier. Each rate gets a 90% Wilson interval. A measure
**meets** its bar when the whole interval is at or above it, **misses** when the whole interval
is below, and is **borderline** when the interval straddles it. Frequency is borderline within
25% either side of its bar.

Verdicts, applied in order:

1. **Not enough data:** fewer than 5 eligible people, or under 14 days of exposure.
2. **Cut:** adoption under half its bar and retention under its bar (a feature nobody adopted
   counts as under). Leaning when the half-bar adoption check or the retention check is
   borderline.
3. **Keep:** every judged measure at or above its bar. Leaning when any of them is borderline.
4. **Improve:** everything else, with a reason for each miss: "People try it but don't come
   back." (retention), "People who find it keep using it, so it may be hard to find."
   (adoption), "Few people use it, and those who do rarely return." (both), "People start it but
   don't finish." (completion) and "Used less often than a <tier> feature should be."
   (frequency, with "an" before "occasional"). Leaning when every missed measure is borderline.

The `--json` model carries, per feature, `tier`, `use`, `eligible`, `exposureDays`, a `measures`
object (each with its counts, `rate` or `value`, `interval`, `bar`, `state` and `met`) and a
`verdict` with `kind`, `leaning`, `reasons` and the `borderline` measures it rests on.
Retired features are in a separate `retired` list with `retired` (the version), the same counts
and `measures`, and no `verdict`.

## Qualitative notes

Keep what people say in `~/.feature-tracking/<app id>/notes.md`, beside the inbox (it is read
from there even when `--from` names another inbox): one `## <feature id>` heading per feature,
`## app` for notes about the app as a whole, and bullets (`-`, `*` or `+`) that start with a
date.

```markdown
## export
- 2026-12-10, Priya: never found the export button
- 2026-12-12: exported the wrong file
  (a line indented under a bullet continues it)
```

- A heading may use a feature's old id from its `formerly`. `## app` is always allowed: its notes
  go under the plan's `app` feature when the plan declares one, and in an app-level "Notes" block
  above the features table otherwise. Any other heading that names no plan feature, retired ones
  included, is listed in the data notes and its bullets are not shown.
- Each feature gets a "Notes" line under its verdict reasons with the count of notes dated in the
  report window, which expands to them, newest first (at most 50, then "and N more"). Notes
  dated before the window are counted as "earlier", and those after `--until` as "later";
  neither kind is listed. A note longer than 1000 characters is cut short.
- These lines are listed in the data notes with their line numbers: a bullet that does not start
  with a real `YYYY-MM-DD` date, a bullet outside any `##` heading, a heading with no space after
  its `#`s (the bullets after it are listed too, so none lands under the wrong feature), and an
  indented bullet with no dated bullet above it. A notes file that cannot be read, is not a
  regular file or is larger than 8 MiB is named there too; a missing one is not an error.
- Note text is escaped like every other value, and notes never change a measure or a verdict.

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
    success: { expect: 'regular', use: ['started'], start: 'started', finish: 'finished' },
    events: {
      started: { props: { format: ['pdf', 'csv'] } },
      finished: { props: { format: ['pdf', 'csv'], ms: 'number' } },
    },
  },
} as const;
```

`success` is optional. Its keys:

- `expect`: the tier, `core`, `regular` or `occasional` (default `regular`)
- `use`: the event ids that count as a use (default: all of the feature's events)
- `start` and `finish`: event ids, given together, to measure completion
- `adoption`, `retention`, `completion`: bar overrides, numbers above 0 and at most 1
- `frequency`: a bar override in uses per active week, a number above 0

An unknown tier or key, a `use`, `start` or `finish` naming an undeclared event, `start` without
`finish`, a `completion` bar without both, or an out-of-range bar fails plan validation.

An event's `props` maps each prop to `'string'`, `'number'`, `'boolean'` or a list of strings,
such as `['pdf', 'csv']`. Any other type fails plan validation, as does a feature or event key
the plan does not define.

### Renames, merges, splits and retirement

Feature ids are internal keys: renaming a feature in the UI only edits its `description`. When
an id or an event name does change, the plan keeps the history with `formerly`:

```ts
export const plan = {
  calm: {
    description: 'Hide everything but the current paragraph',
    added: '0.3.0',
    formerly: ['zen', 'focus'],
    events: { entered: {}, finished: { formerly: ['done'] } },
  },
  labels: {
    description: 'Label a document',
    added: '0.5.0',
    formerly: ['tags'],
    events: { applied: { formerly: ['tags.added'] }, removed: {} },
  },
  print: {
    description: 'Print the document',
    added: '0.1.0',
    retired: '0.9.0',
    events: { printed: {} },
  },
} as const;
```

- **Rename a feature:** list every past id in the new entry's `formerly`, as one flat list
  (`calm` was `zen`, then `focus`). Records named `zen.entered` or `focus.entered` are read as
  `calm.entered`. Like every record, they count only when sent from a version at or after the
  entry's `added`, so keep the feature's original `added` when you change its id.
- **Rename an event:** list its past names in the event's `formerly`. A short name (`done`) is
  read within the feature and its past ids, so `focus.done` counts as `calm.finished`.
- **Merge:** the surviving entry lists the old feature in `formerly`, and the old entry is
  removed. When an event also changed name, its `formerly` names the full old event
  (`tags.added`). A person who used either feature counts once. Exposure keeps the surviving
  entry's own `added`: the old feature's records count only from versions at or after it.
- **Split:** retire the old feature and add the new ones; each new feature counts from its own
  `added`.
- **Retire:** add `retired: '<version>'`, later than `added`. The feature leaves the verdict
  table and is listed under "Retired" with its last measured numbers. Its events stay known, and
  its records from versions at or after `retired` are ignored. Its exposure ends at the last
  record from a version before `retired`.

Aliases apply before any measure. The plan fails validation when an id is both a live feature
and someone's former id, when an event name is both live and a former name, when two entries
claim the same former id or name (including a full former event name under another feature's
former id, such as `focus.done` when `calm` lists `focus`), or when a `formerly` entry is not a
valid id or name.

## setup

Copy the logger into an Electron app, with an empty tracking plan beside it, or upgrade a copy
that is out of date. Setup never writes until the user agrees.

### 1. Find the app folder

The **app folder** is the folder holding the app's `package.json`, usually the repo root. Use
the one the user names, or the current project when they name none.

The **tracking folder** is where the logger and the plan live: `src/feature-tracking/` inside
the app folder by default. When the user wants it elsewhere, or an existing copy lives
elsewhere, pass `--into <folder>`, relative to the app folder. Pass the same `--into` on every
later run, or setup will look in the default folder and offer a fresh copy there.

### 2. Run the script without consent

```bash
node <this skill's folder>/scripts/setup.mjs <app folder> [--into <folder>]
```

This run only reports. The script:

- checks its arguments first: a missing app folder or one that does not exist, an `--into` that
  is empty, absolute or outside the app folder (including through a link), a tracking folder that is a file, or an unknown
  flag stops the run (exit 2) with a message saying what is wrong
- detects the app's kind. An app is Electron when its `package.json` lists `electron` in
  `dependencies` or `devDependencies`. Any other project, or a folder with no `package.json`,
  is refused (exit 2) with a message saying so, and nothing is written. Tauri is not supported
  yet
- compares each template file in `templates/core/` and `templates/electron/` with the app's
  copy at the same path in the tracking folder, by its
  [template version header](templates/README.md#template-version-header), and lists each as:
  - `new`: no copy yet; setup will copy it
  - `current`: the copy has the template's version; left alone
  - `stale`: the copy has an older version. The line shows both versions and how many lines the
    upgrade adds and removes. An upgrade replaces the whole file, so any edits made to the copy
    are lost
  - `newer`: the copy has a newer version than the skill's; left alone
  - `unrecognised`: the copy has no header for that file, is not a file, or its path inside the
    tracking folder passes through a symbolic link or junction; left alone, and nothing is
    written through the link
- lists `plan.ts`, the tracking plan, as `new` (setup will create it with no features), `exists`
  (left alone, whatever it holds) or `unrecognised` (a link or not a file; left alone)
- prints the list and ends with "Nothing written", or says the copy is up to date

Add `--json` when you need the report model: stdout's first line is then the model as JSON
(`runtime`, `app`, `folder`, `files` with each `path`, `state`, `from`, `to` and, for a stale
file, `added` and `removed`, then `plan`, `pending`, `wrote` and `written`), and the summary
follows it.

### 3. Ask, then run with consent

Show the user the list. When anything is `stale`, say which files an upgrade replaces and that
their own edits to those files are lost; offer to show the full change with a diff of their
copy against the template file under `templates/` before they decide. Ask whether to go ahead.
Only when the user agrees, run the same command with `--yes`:

```bash
node <this skill's folder>/scripts/setup.mjs <app folder> [--into <folder>] --yes
```

With `--yes` the script copies the `new` files, replaces the `stale` ones and creates `plan.ts`
when the folder has none. It never touches a `current`, `newer` or `unrecognised` file, an
existing `plan.ts`, or any other file in the tracking folder. It ends with the files it wrote.
If the user declines, write nothing and say so.

### 4. Wire it in

Setup copies files only. Tell the user what is left, following
[templates/README.md](templates/README.md): call `setupTrackingMain` in the main process,
`exposeTracking` in the preload script and `startRendererTracking` in the renderer, and set
`allowImportingTsExtensions` or `rewriteRelativeImportExtensions` in the app's `tsconfig.json`.
The new plan has no features, so `analyse` refuses it until a feature is added.

## Logger templates

`templates/` holds the logger an app copies in: the TypeScript `track()` core and the Electron
main-process writer. [templates/README.md](templates/README.md) describes each file, the
template version header, and the IPC trust rules.

`track()` is typed from the tracking plan, so an undeclared event, wrong props, or a retired
feature fail to compile. A type fixture proves it, outside `npm test`. Run it from the repo root
(it fetches TypeScript with `npx`):

```sh
npx -p typescript tsc -p skills/feature-tracking/template-tests/types
```

No output and exit code 0 mean the types hold. See
[Checking the types](templates/README.md#checking-the-types).
