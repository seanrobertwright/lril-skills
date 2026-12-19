# Logger templates

The logger source an app copies in. `/feature-tracking setup` copies these files into the
app's tracking folder (see the skill's SKILL.md). The app owns its copy: there is no package to
install.

| File | Runs in | What it does |
| --- | --- | --- |
| `core/track.ts` | any process | `track()` typed from the tracking plan, v1 record assembly, the off switch, the `Sink` interface, `startSession`, `parseRecord` |
| `core/clock.ts` | any process | the one date helper: UTC timestamps and dates |
| `electron/writer.ts` | main | the only writer: run files, size-cap parts, `currentFile`, `finished`, `markSent`, `export` |
| `electron/zip.ts` | main | the export zip, built on Node's zlib |
| `electron/main.ts` | main | `setupTrackingMain({ app, ipcMain, isTrustedSender })`: session, install id, writer, IPC handlers |
| `electron/preload.ts` | preload | `exposeTracking({ contextBridge, ipcRenderer })`: exposes `window.featureTracking` |
| `electron/renderer.ts` | renderer | `startRendererTracking({ enabled })`: a tracker whose `Sink` sends records over IPC |
| `electron/channels.ts` | main, preload | the IPC channel names |

The Electron modules take Electron's `app`, `ipcMain`, `ipcRenderer` and `contextBridge` as
arguments instead of importing `electron`, so they run and are tested in plain Node.

The templates import each other with `.ts` extensions. The app's `tsconfig.json` needs
`allowImportingTsExtensions` (with `noEmit`, as bundler setups such as Vite use) or
`rewriteRelativeImportExtensions` (when `tsc` emits the JavaScript).

## IPC and trust

Renderers reach the writer through two IPC channels only: the run's session and `append`. The
main process refuses a message on either unless the app's `isTrustedSender(event)` accepts its
sender. `trustOrigins` from `electron/main.ts` builds that check from exact origins:

```ts
setupTrackingMain({ app, ipcMain, isTrustedSender: trustOrigins('app://main') });
```

It compares the origin of `event.senderFrame.url` with each given origin for equality, never by
prefix. Give origins only: an argument with a path other than `/`, a query, a hash or user info
throws. Pages loaded from `file:` have no origin to compare, so serve them from a custom
protocol or write your own check.

Every record must parse as a v1 record within the size limits in `RECORD_LIMITS`, exported
from `core/track.ts`: the longest `name`, the most props, the longest prop key, the longest
string prop value and the longest `user` label. The type checks cannot see lengths, so a record
for a declared event, sent from type-checked code, is refused too when it is over a limit. A
refused record is not written. The only sign of it is a call to `onError` in the main process,
so pass an `onError` that logs where you will see it. The main process keeps only a record's `ts`, `name`,
`props` and `user`: it stamps `install`, `run`, `app`, `os`, `runtime` and `dev` from its own
session, and the writer stamps `seq`.

Listing, moving and exporting run files are not on IPC. The "Export usage data" menu item and
any later uploader run in the main process and call the `writer` that `setupTrackingMain`
returns. `markSent` accepts only a batch id the writer itself lists in `finished()`, and moves
that file from the log folder into `sent/`; the batch's `file` field is never used to find the
file.

## Template version header

The first line of every template file is its template version header:

```text
// feature-tracking template: <path> v<version>
```

`<path>` is the file's path inside this folder, such as `electron/writer.ts`. `<version>` is a
positive integer, raised whenever the file changes in a way an app's copy should pick up. The
setup script compares the header of an app's copy with the header here to tell when the copy is
out of date, and replaces an older copy only when the user agrees.
The header version is separate from the record format version `v`.

## Sequence numbers

The analysis treats (`install`, `run`, `seq`) as a record's key. In Electron the main-process
writer owns `seq`: it stamps every record with its own per-run count and ignores the number a
window's tracker sent, so any number of windows can track in one run.

## Checking the types

`track()` rejects undeclared events, wrong or missing props, and events of retired features at
compile time. The type fixture in `template-tests/types` proves it. Each call marked
`@ts-expect-error` must fail to compile, and every other call must compile. It runs outside
`npm test`, because this repo has no dependencies. Run it from the repo root (it fetches
TypeScript with `npx`, which needs network the first time):

```sh
npx -p typescript tsc -p skills/feature-tracking/template-tests/types
```

No output and exit code 0 mean the types hold.

## Shared run-file fixture

`template-tests/fixtures/` holds a run file in the v1 record format. The fixture test checks
that the Electron writer writes exactly these bytes for the same records.
`template-tests/analyse-crosscheck.test.mjs` runs the real analyse script over the same file,
and over a run file the core and writer produce in the test, and checks every record is read.
