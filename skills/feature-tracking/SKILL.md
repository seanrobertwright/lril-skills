---
name: feature-tracking
description: Measure which features of a desktop app (Tauri or Electron) people actually use. Three modes. setup copies the event logger and an empty tracking plan into a Tauri or Electron app, or upgrades an old copy with consent; instrument adds a feature to the TypeScript tracking plan and puts typed track() calls into its code, for a new or existing feature, including renames, merges, splits and retirement; analyse reads the JSONL run files people exported against the plan and writes an HTML report of each feature's adoption, retention, frequency and completion with a keep, improve, cut or not-enough-data verdict, plus a chat summary. Use for /feature-tracking setup, instrument or analyse; when the user asks to add usage tracking to their app; says "track this feature", "add tracking to X" or "instrument X"; asks to rename, merge, split or retire a tracked feature; or asks "is anyone using X", which features get used, whether to keep or cut a feature, or for a feature usage report.
---

# Feature Tracking

Find out which features of an app people use. Records live on each person's machine as JSONL,
one file per app run. People export them and send them to the developer, who drops them in the
app's inbox folder. This skill reads them against the app's **tracking plan** and reports on each
feature.

This skill has three modes:

- Run [`setup`](#setup) when the user types `/feature-tracking setup` or asks to add usage
  tracking to their app.
- Run [`instrument`](#instrument) when the user types `/feature-tracking instrument`, asks to
  track a feature ("track this feature", "add tracking to search"), or asks to rename, merge,
  split or retire a tracked feature.
- Run [`analyse`](#analyse) when the user types `/feature-tracking analyse` or asks how their
  features are being used ("is anyone using search?", "should I cut export?").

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
  not a whole number of weeks from 1 to 104, an `--until` that is not a real `YYYY-MM-DD` date in
  1970 or later, a `--from` folder or `--plan` file that does not exist, or an unknown flag stops
  the run (exit 2) with a message saying what is wrong
- checks the plan: every feature needs a non-empty `description`, an `added` version like
  `1.2.3`, and at least one event, and no feature or event id may contain a dot or whitespace,
  nor pass the writers' size limits (see [Tracking plan](#tracking-plan)). The optional
  `success`, `formerly`, `retired` and `props` are checked too (see
  [Tracking plan](#tracking-plan)). A malformed plan stops the run (exit 2) with every problem
  listed
- reads every `.jsonl` file and every `.zip` export at any depth under the inbox,
  `~/.feature-tracking/<app id>/inbox/` by default, so exports can be dropped in as they arrive.
  Each line is one record. One run reads at most 512 MiB of run-file text, loose `.jsonl` files
  and unpacked zip entries together. A zip it cannot read, or one that would unpack past the
  size limits (256 MiB per entry, 512 MiB per zip), any file in the inbox larger than 256 MiB, a
  file or zip that would pass what is left of the 512 MiB, or a subfolder it cannot open is named
  in the data notes, none of its records are used, and the rest is read. Each export holds every
  run file the app still keeps, so a newer export repeats an older one: remove superseded
  exports from the inbox. The repeats are de-duplicated, but they still count against the
  512 MiB, and the files read after it is spent are left unread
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
  so one person on two machines counts once. One install is one person: when any record from an
  install carries a label, all of that install's records count under a label, so records sent
  before `setUser`, or by a second tracker in the same app that never set it, join the labelled
  ones. An unlabelled record takes its install's earliest label
- leaves out every record with `dev: true`, so the developer's own test clicks never count, and
  every record outside the window, except that a retired feature is measured over all its
  records before the window's end (see below)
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
  after it gives each one's lifetime numbers, with no verdict. Those numbers count every record
  from a version before `retired` up to the window's end, however old, so they do not fall to
  zero once the feature's records leave the window; its notes likewise include those dated
  before the window. Data notes come last. The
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

Give the user the summary as printed, and the report path so they can open it. Say which verdicts
are only leaning, and never present a leaning verdict or "not enough data" as settled. If the run
stopped with exit 2, pass on its message as it is and say what to fix. Never guess numbers.

## instrument

Add a feature to the tracking plan and put `track()` calls into the code that implements it, or
add tracking to a feature that already exists. No script writes anything in this mode: you edit
the plan and the code, then check both. The
[worked example](references/instrument-example.md) walks through one feature end to end.

### 1. Read the plan and the code

- Find the plan as in [analyse](#1-find-the-app-id-and-the-plan): the module that exports
  `plan`, `plan.ts` in the tracking folder (`src/feature-tracking/` by default). When the app
  has none, it is not set up: offer [`setup`](#setup) first.
- Find the app's tracker: its call to `startRendererTracking<typeof plan>(…)` in an Electron
  renderer or `startWebviewTracking<typeof plan>(…)` in a Tauri webview. `track()` checks
  names and props against the plan only when the tracker is made with `<typeof plan>`; if the
  type argument is missing, say so and add it. If the app makes no tracker yet, setup's wiring
  is unfinished (see [Wire it in](#4-wire-it-in)).
- Read the feature's code: where the person starts the action, where it succeeds, and where it
  is cancelled or fails.
- Look for an entry the feature already has, under its id or under another id that lists it in
  `formerly`. Extend that entry rather than add a second one.

### 2. Write the entry

Add one entry to `plan` and keep the `as const` at its end, so `track()` is typed from the
literal values. The fields (see [Tracking plan](#tracking-plan) for the full rules):

- **Id:** a short internal key without a dot, such as `search`. It never changes when the
  feature's visible name does, so do not copy the UI label: that goes in `description`. It must
  not be an id another entry uses or lists in `formerly`.
- **`description`:** one line saying what the feature does. Required.
- **`added`:** a version like `1.2.3`, the first app version that will send this feature's
  records: usually the next release after the `version` in the app's `package.json`. Ask the
  user when the next version is not clear. A person counts toward the feature from their first
  record on a version at or after `added`, so an `added` older than the first release with the
  calls makes people on the versions between count as eligible people who never used it, and an
  `added` newer than that release ignores the records sent from the versions before it.
- **`events`:** one per moment a person chose to act and the action happened, usually two to
  four. Name each for what happened (`ran`, `hit-opened`), never with a dot; the full name
  `track()` takes is `<feature>.<event>`.
- **`props`** on an event: each one `'string'`, `'number'`, `'boolean'` or a list of strings
  such as `['document', 'all']`. Prefer a list when the values are known, and a number for
  counts and durations. Never send what the person wrote or who they are: no typed text, file
  names, paths or email addresses. Send a length or a count instead. Keep within the record
  limits (`RECORD_LIMITS` in `core/track.ts`: at most 32 props, keys up to 64 characters and
  string values up to 256): the writer's side (the Electron main process or the Tauri Rust
  core) refuses a record over a limit and it is not written. In Tauri, Rust code can also call
  `track` on the managed `Tracking`; those calls are not type-checked against the plan, so check
  their names against the entry by hand.
- **`success`:** `expect`, the tier from [Measures and verdicts](#measures-and-verdicts) (`core`
  for something most people should use most weeks, `occasional` for something used now and
  then, `regular` otherwise); `use`, the events that count as a real use when some events are
  not (opening a panel and closing it is not a use); and `start` with `finish`, given together,
  when the feature is a flow that can be abandoned. Add a bar override only when the user gives
  a reason for it.

The plan accepts only the keys it knows. A feature takes `description`, `added`, `retired`,
`formerly`, `success` and `events`; an event takes `props` and `formerly`; `success` takes the
keys listed under [Tracking plan](#tracking-plan). Anything else fails plan validation.

### 3. Place the `track()` calls

- Call `track()` once per action, after the action has happened: after the `await` that does the
  work succeeds, not when a button renders, on hover, or before a step that can still fail.
- Never call it from code that re-runs on its own, such as a render function or an effect.
- Put the `start` event where the flow begins and the `finish` event where it succeeds. A
  cancelled or failed flow sends no `finish`.
- Pass every prop the event declares and nothing else; an event with no props takes none.
- `track()` never throws and does nothing while tracking is off, so it needs no `try` or check
  around it.

### 4. Check

Check the plan with the same validation `analyse` runs, without any run files:

```bash
node <this skill's folder>/scripts/check-plan.mjs <plan file>
```

It needs the same Node as `analyse`. On a valid plan it prints `Plan OK` and one line per
feature (`added`, its tier or `retired` version, former ids, events) and exits 0. Otherwise it
lists every problem and exits 2; fix them and run it again. The empty plan setup writes fails
with "the plan declares no features" until the first feature is added.

Then run the app's type check: its `typecheck` script when `package.json` has one, or
`npx tsc --noEmit` in the app folder. An undeclared event, a wrong or missing prop, or a call to
a retired feature fails to compile. Fix every error.

Tell the user what you added: the entry, the files where calls went, and the `added` version,
from which the feature is measured. `analyse` gives a feature no verdict until it has at least 5
eligible people and 14 days of exposure.

### A feature that already exists

The same steps apply. Set `added` to the release that first ships the new calls, not the
version the feature first shipped in, for the reason given under `added` above.

When you add an event to a feature already in the plan, keep its `added`. Versions from `added`
up to the release with the new event cannot send it, so do not make a new event the only `use`
event until most people have updated.

### Changing an id: warn first

Before you change a feature id or an event id that is already in the plan, stop and tell the
user what it does, and change it only when they agree:

- Records already sent under the old name count toward the feature only when the old name is
  listed in `formerly`. Without it they are listed under "Unknown events" in the data notes, and
  the feature's history starts again.
- Every `track()` call using the old name stops compiling, and must change in the same edit.

A new visible name is not a reason to change the id: edit `description` instead. When the id
does change, use the rules in
[Renames, merges, splits and retirement](#renames-merges-splits-and-retirement):

- **Rename** a feature or an event: give the entry the new id and list every past id in its
  `formerly`, as one flat list; for an event, list its past names in the event's `formerly`.
  Keep the feature's original `added`.
- **Merge** one feature into another: list the old id in the surviving entry's `formerly` and
  remove the old entry. When an old event maps to a survivor's event with another name, list
  the full old name (`tags.added`) in that event's `formerly`. Move the old feature's calls to
  the survivor's events. The old feature's records count only from versions at or after the
  survivor's `added`.
- **Split** one feature into several: keep the old entry and add `retired`, then add each new
  feature with its own `added` and no `formerly` naming the old id. A retired feature's id is
  still in the plan, so naming it in a `formerly` fails validation. The new features start
  fresh: the report never guesses which old use belonged to which new feature. Replace the old
  calls with calls to the new features.
- **Retire** a removed feature: add `retired: '<version>'`, the first version that no longer
  ships it, which must be later than `added`. Keep the entry, so its events stay known.
  `track()` calls to a retired feature fail to compile, so remove them in the same change.
  Records from versions at or after `retired` are ignored.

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
and `measures`, and no `verdict`. Their counts cover every record before the window's end, not
only the window.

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
  neither kind is listed. A retired feature's notes, like its numbers, run from the earliest up
  to the window's end, so it has no "earlier" ones. A note longer than 1000 characters is cut short.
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

The format maps onto an OpenTelemetry log record, though nothing converts it yet: `ts` is the
`Timestamp`, `name` the `EventName`, `props` the `Attributes`, and the other fields (`v`, `seq`,
`install`, `run`, `app`, `os`, `runtime`, `dev` and `user`) the `Resource`.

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

Plan validation also refuses what the event writers would refuse in records of an event, so
no feature's records are dropped without a word: whitespace in a feature or event id, a full
`<feature>.<event>` name longer than 200 characters, more than 32 props on one event, a prop key
longer than 64 characters, and a listed prop value longer than 256 characters. These are the
writers' `RECORD_LIMITS`; a `user` label is limited to 128 characters, and `setUser` refuses a
longer one.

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
  table and is listed under "Retired" with its lifetime numbers, counted over all its records
  before the window's end, not only those in the window. Its events stay known, and
  its records from versions at or after `retired` are ignored. Its exposure ends at the last
  record from a version before `retired`.

Aliases apply before any measure. The plan fails validation when an id is both a live feature
and someone's former id, when an event name is both live and a former name, when two entries
claim the same former id or name (including a full former event name under another feature's
former id, such as `focus.done` when `calm` lists `focus`), or when a `formerly` entry is not a
valid id or name.

## setup

Copy the logger into an Electron or Tauri app, with an empty tracking plan beside it, or upgrade
a copy that is out of date. Setup never writes until the user agrees.

### 1. Find the app folder

The **app folder** is the folder holding the app's `package.json` (and, for Tauri, its
`src-tauri/` folder), usually the repo root. Use the one the user names, or the current project
when they name none.

The **tracking folder** is where the logger and the plan live: `src/feature-tracking/` inside
the app folder by default. When the user wants it elsewhere, or an existing copy lives
elsewhere, pass `--into <folder>`, relative to the app folder. Pass the same `--into` on every
later run, or setup will look in the default folder and offer a fresh copy there.

For Tauri, the Rust side of the logger goes to `src-tauri/src/feature_tracking/`, because Rust
modules live in the crate's `src/` folder. That folder is fixed; `--into` moves only the
TypeScript side.

### 2. Run the script without consent

```bash
node <this skill's folder>/scripts/setup.mjs <app folder> [--into <folder>]
```

This run only reports. The script:

- checks its arguments first: a missing app folder or one that does not exist, an `--into` that is
  empty, absolute or outside the app folder (including through a link), a tracking folder that is a
  file, or an unknown flag stops the run (exit 2) with a message saying what is wrong
- detects the app's kind. An app is Electron when its `package.json` lists `electron` in
  `dependencies` or `devDependencies`, and Tauri when it has a `src-tauri/` folder holding
  `tauri.conf.json`, `tauri.conf.json5` or `Tauri.toml`. A project that is both, or neither, is
  refused (exit 2) with a message saying so, and nothing is written. A `package.json` that lists
  `@tauri-apps/api` or `@tauri-apps/cli` but not `electron`, in a folder with no `src-tauri/`
  config, is refused with a message asking for the folder that holds `src-tauri/`; one that
  also lists `electron` is set up as Electron. For Tauri, a `src-tauri/src/feature_tracking`
  that leads outside the app folder through a link is refused too
- picks the template files: `templates/core/` and `templates/electron/` for Electron;
  `templates/core/` and `templates/tauri/` for Tauri, plus the Rust files of
  `templates/tauri-rust/`, which land in `src-tauri/src/feature_tracking/` without the
  `tauri-rust/` folder name
- compares each template file with the app's copy where it lands, by its
  [template version header](templates/README.md#template-version-header), and lists each, by
  its path in the app folder, as:
  - `new`: no copy yet; setup will copy it
  - `current`: the copy has the template's version; left alone
  - `stale`: the copy has an older version. The line shows both versions and how many lines the
    upgrade adds and removes. An upgrade replaces the whole file, so any edits made to the copy
    are lost
  - `newer`: the copy has a newer version than the skill's; left alone
  - `unrecognised`: the copy has no header for that file, is not a file, or its path inside the
    tracking folder (or the Rust folder) passes through a symbolic link or junction; left alone,
    and nothing is written through the link
- lists `plan.ts`, the tracking plan, as `new` (setup will create it with no features), `exists`
  (left alone, whatever it holds) or `unrecognised` (a link or not a file; left alone)
- prints the list and ends with "Nothing written", or says the copy is up to date

Add `--json` when you need the report model: stdout's first line is then the model as JSON
(`runtime`, `app`, `folder`, for Tauri `rustFolder`, `files` with each `path` (its template
path), `target` (where it lands, relative to the app folder), `state`, `from`, `to` and, for a
stale file, `added` and `removed`, then `plan`, `pending`, `wrote` and `written`), and the
summary follows it.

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
[templates/README.md](templates/README.md), and set `allowImportingTsExtensions` or
`rewriteRelativeImportExtensions` in the app's `tsconfig.json` either way:

- Electron: call `setupTrackingMain` in the main process, `exposeTracking` in the preload script
  and `startRendererTracking` in the renderer, and add the menu items from
  `createTrackingControls` (the tracking checkbox, "Export usage data" and "Reveal usage data")
  to the app's menu.
- Tauri: add the crates under [Tauri wiring](templates/README.md#tauri-wiring) to
  `src-tauri/Cargo.toml`, declare `mod feature_tracking;` in `src-tauri/src/lib.rs`, call
  `setup_tracking` in the builder's `setup` hook with the app's trusted origins, register the two
  commands with `tauri::generate_handler!`, register the dialog and opener plugins and add the
  `usage_data_menu` submenu (the tracking checkbox, "Export usage data" and "Reveal usage data") to
  the app's menu, and call `startWebviewTracking` with Tauri's `invoke` in the webview. Rust code
  can record events with `track` on the managed `Tracking`; those calls are not type-checked against
  the plan, so the analysis lists events the plan does not declare under "Unknown events" rather
  than dropping them.

The new plan has no features, so `analyse` refuses it until a feature is added.

## Logger templates

`templates/` holds the logger an app copies in: the TypeScript `track()` core, the Electron
main-process writer, the Tauri webview sink and Rust writer, and for both runtimes the in-app
controls: a persisted tracking on/off setting, "Export usage data" and "Reveal usage data".
[templates/README.md](templates/README.md) describes each file, the template version header,
and the IPC trust rules.

`track()` is typed from the tracking plan, so an undeclared event, wrong props, or a retired
feature fail to compile. A type fixture proves it, outside `npm test`. Run it from the repo root
(it fetches TypeScript with `npx`):

```sh
npx -p typescript tsc -p skills/feature-tracking/template-tests/types
```

No output and exit code 0 mean the types hold. See
[Checking the types](templates/README.md#checking-the-types).

The Rust writer has its own cargo test, also outside `npm test`, covering the same behaviours
as the Electron writer's tests. Run it from the repo root (it needs a Rust toolchain):

```sh
cargo test --manifest-path skills/feature-tracking/template-tests/tauri-writer/Cargo.toml
```

See [Testing the Rust writer](templates/README.md#testing-the-rust-writer).
