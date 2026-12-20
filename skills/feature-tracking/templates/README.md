# Logger templates

The logger source an app copies in. `/feature-tracking setup` copies these files into the
app's tracking folder, and for a Tauri app the Rust side into `src-tauri/src/feature_tracking/`
(see the skill's SKILL.md). The app owns its copy: there is no package to
install.

| File | Runs in | What it does |
| --- | --- | --- |
| `core/track.ts` | any process | `track()` typed from the tracking plan, v1 record assembly, the off switch, the `Sink` interface, `startSession`, `parseRecord` |
| `core/clock.ts` | any process | the one date helper: UTC timestamps and dates |
| `electron/writer.ts` | main | the only writer: run files, size-cap parts, `currentFile`, `finished`, `markSent`, `export` |
| `electron/zip.ts` | main | the export zip, built on Node's zlib |
| `electron/main.ts` | main | `setupTrackingMain({ app, ipcMain, isTrustedSender })`: session, install id, writer, tracking setting, IPC handlers |
| `electron/setting.ts` | main | `openTrackingSetting`: the tracking on/off setting kept in the app's data folder |
| `electron/controls.ts` | main | `createTrackingControls`: the tracking checkbox, "Export usage data" and "Reveal usage data" menu items |
| `electron/preload.ts` | preload | `exposeTracking({ contextBridge, ipcRenderer })`: exposes `window.featureTracking` |
| `electron/renderer.ts` | renderer | `startRendererTracking({ enabled })`: a tracker whose `Sink` sends records over IPC |
| `electron/channels.ts` | main, preload | the IPC channel names |
| `tauri/webview.ts` | Tauri webview | `startWebviewTracking({ invoke, enabled })`: a tracker whose `Sink` sends records over Tauri IPC |
| `tauri-rust/writer.rs` | Tauri core | the only writer: run files, size-cap parts, `current_file`, `finished`, `mark_sent`, `export` |
| `tauri-rust/tracking.rs` | Tauri core | `Tracking`: the session, the webview's `append`, Rust-side `track`, and the writer calls |
| `tauri-rust/commands.rs` | Tauri core | the Tauri glue: `setup_tracking` and the two commands |
| `tauri-rust/setting.rs` | Tauri core | `TrackingSetting`: the tracking on/off setting kept in the app's data folder |
| `tauri-rust/controls.rs` | Tauri core | what Export and Reveal do: `write_export`, `reveal_target`, `export_file_name` |
| `tauri-rust/menu.rs` | Tauri core | the Tauri glue for the controls: the `usage_data_menu` submenu |
| `tauri-rust/record.rs` | Tauri core | the v1 record, `parse_record` and `RECORD_LIMITS`, as in `core/track.ts` |
| `tauri-rust/session.rs` | Tauri core | the install id kept between launches and the run id |
| `tauri-rust/trust.rs` | Tauri core | `TrustedOrigins`: which pages may call the commands |
| `tauri-rust/clock.rs` | Tauri core | the Rust side's one date helper: UTC timestamps and dates |
| `tauri-rust/zip.rs` | Tauri core | the export zip, with stored entries and no crate |
| `tauri-rust/mod.rs` | Tauri core | the `feature_tracking` module |

The Electron modules take Electron's `app`, `ipcMain`, `ipcRenderer` and `contextBridge` as
arguments instead of importing `electron`, so they run and are tested in plain Node. The same
goes for `tauri/webview.ts`, which takes Tauri's `invoke`.

Setup copies `core/` and `electron/` or `core/` and `tauri/` into the app's tracking folder. For
Tauri it copies the files of `tauri-rust/` into `src-tauri/src/feature_tracking/`, without the
`tauri-rust/` folder name, because Rust modules must live in the crate's `src/` folder. That
folder is fixed: `--into` moves only the TypeScript side.

The templates import each other with `.ts` extensions. The app's `tsconfig.json` needs
`allowImportingTsExtensions` (with `noEmit`, as bundler setups such as Vite use) or
`rewriteRelativeImportExtensions` (when `tsc` emits the JavaScript).

## Electron IPC and trust

In Electron, renderers reach the writer through two IPC channels only: the run's session and
`append`. The main process refuses a message on either unless the app's `isTrustedSender(event)`
accepts its sender. `trustOrigins` from `electron/main.ts` builds that check from exact origins:

```ts
setupTrackingMain({ app, ipcMain, isTrustedSender: trustOrigins('app://main') });
```

It compares the origin of `event.senderFrame.url` with each given origin for equality, never by
prefix. Give origins only: an argument with a path other than `/`, a query, a hash or user info
throws. Pages loaded from `file:` have no origin to compare, so serve them from a custom
protocol or write your own check.

Every record must parse as a v1 record within the size limits in `RECORD_LIMITS`, exported from
`core/track.ts`: the longest `name`, the most props, the longest prop key, the longest string prop
value and the longest `user` label. The type checks cannot see lengths, so a record for a declared
event, sent from type-checked code, is refused too when it is over a limit. A refused record is not
written. The only sign of it is a call to `onError` in the main process, so pass an `onError` that
logs where you will see it. The main process keeps only a record's `ts`, `name`, `props` and `user`:
it stamps `install`, `run`, `app`, `os`, `runtime` and `dev` from its own session, and the writer
stamps `seq`.

Listing, moving and exporting run files are not on IPC, and neither is the tracking setting. The
[in-app controls](#in-app-controls) and any later uploader run in the main process and use the
`writer` and `setting` that `setupTrackingMain` returns. `markSent` accepts only a batch id the
writer itself lists in `finished()`, and moves that file from the log folder into `sent/`; the
batch's `file` field is never used to find the file.

## Tauri wiring

The Rust templates target Tauri v2. Add the crates they use to `src-tauri/Cargo.toml` (most
Tauri apps already have `serde` and `serde_json`). `serde` and `serde_json` are the versions the
cargo test is pinned to. `uuid` is used only by `commands.rs`, which the cargo test does not
build; 1.29.3 is the version it was type-checked with (see
[Testing the Rust writer](#testing-the-rust-writer)). Later 1.x versions of all three should
work. The two plugins are used only by `menu.rs`, from Rust; 2.9.0 and 2.7.3 are the versions it
was type-checked with, and later 2.x versions should work:

```toml
[dependencies]
serde = { version = "1.0.228", features = ["derive"] }
serde_json = "1.0.150"
uuid = { version = "1.29.3", features = ["v4"] }
tauri-plugin-dialog = "2.9.0"
tauri-plugin-opener = "2.7.3"
```

Declare the module and start tracking in `src-tauri/src/lib.rs`:

```rust
mod feature_tracking;

use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            feature_tracking::setup_tracking(app.handle(), feature_tracking::SetupOptions {
                trusted_origins: vec!["tauri://localhost".into(), "http://tauri.localhost".into(), "http://localhost:1420".into()],
                os: None,
                max_bytes: None,
                on_error: None,
            })?;
            // The in-app controls, here added to Tauri's default menu.
            let menu = tauri::menu::Menu::default(app.handle())?;
            menu.append(&feature_tracking::usage_data_menu(app.handle())?)?;
            app.set_menu(menu)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            feature_tracking::commands::feature_tracking_session,
            feature_tracking::commands::feature_tracking_append,
        ])
        .build(tauri::generate_context!())
        .expect("error while building the app")
        .run(|handle, event| {
            if let tauri::RunEvent::Exit = event {
                handle.state::<feature_tracking::Tracking>().close();
            }
        });
}
```

The run files go to `app_log_dir()`, the per-user log folder (`appLogDir()` in the JavaScript
API). The install id is kept in `<app_data_dir>/feature-tracking/install-id`. Records carry the
app version from `tauri.conf.json`, `runtime: "tauri"`, and `dev: true` in a development build.

In the webview:

```ts
import { invoke } from '@tauri-apps/api/core';
import { startWebviewTracking } from './feature-tracking/tauri/webview.ts';
import type { plan } from './feature-tracking/plan.ts';

// The Rust side drops every record while the tracking setting is off, so the webview can leave
// its own switch on.
const tracker = await startWebviewTracking<typeof plan>({ invoke, enabled: () => true });
tracker.track('export.finished', { format: 'pdf', ms: 412 });
```

Rust code records events through the managed `Tracking`:

```rust
app.state::<feature_tracking::Tracking>().track("export.finished", serde_json::json!({ "format": "pdf", "ms": 412 }));
```

Rust-side calls are not type-checked against the plan, so an event the plan does not declare is
written and kept, and the analysis lists it among the unknown events. Only flat string, number
and boolean props are kept. A Rust-side record goes through the same checks and `RECORD_LIMITS`
as a webview's, and a refused one goes to `on_error`; `track` never panics.

### Tauri IPC and trust

The webview reaches the Rust side through two commands only: `feature_tracking_session` and
`feature_tracking_append`. Each passes the calling webview's URL to `Tracking`, which refuses a
page unless its origin equals one of `trusted_origins` exactly, never by prefix. Give origins
only: one with a path other than `/`, a query, a hash or user info is refused at start. A
production build's pages load from `tauri://localhost` on macOS and Linux and from
`http://tauri.localhost` on Windows; list the dev server's origin too for development builds.

A Tauri command sees only the calling webview's URL, the top-level page, not the frame inside it
that made the call. Electron's check reads the calling frame's own URL, so it can refuse an
`<iframe>`; the Tauri check cannot. Any frame inside a trusted page can call the two commands,
so do not load untrusted content in frames of the app's own pages.

Pages from a remote (non-local) origin cannot call app commands at all unless a capability grants
them with `remote`. Without an app manifest, Tauri lets every local window of the app call every
command registered with `generate_handler!`. To limit which windows may call these two, list them in
`src-tauri/build.rs` with `tauri_build::AppManifest::commands`, which generates an `allow-` and a
`deny-` permission for each, and grant the `allow-` permissions in a capability file to the windows
that track:

```rust
fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["feature_tracking_session", "feature_tracking_append"]),
    ))
    .expect("failed to run tauri-build");
}
```

Once an app manifest lists commands, an app command it leaves out is no longer callable from the
webview, so list every app command the app registers.

As in Electron, every record from the webview must parse as a v1 record within `RECORD_LIMITS`
(`tauri-rust/record.rs` holds the same limits, counted in UTF-16 code units as JavaScript
counts them). A refused record is not written and goes to `on_error`, which prints to standard
error unless the app passes its own. The Rust side keeps only a record's `ts`, `name`, `props`
and `user`: it stamps `install`, `run`, `app`, `os`, `runtime` and `dev` from its own session,
and the writer stamps `seq`.

`finished`, `mark_sent` and `export` are not commands, and neither is the tracking setting. The
[in-app controls](#in-app-controls) and any later uploader run on the Rust side and call them on
`app.state::<Tracking>()`. `mark_sent`
accepts only a batch id the writer itself lists in `finished()`, and moves that file from the
log folder into `sent/`; the batch's `file` field is never used to find the file. The Rust
export zip stores its entries uncompressed; the analyse script reads stored and deflated zips
alike.

## In-app controls

Both runtimes get the same three controls, for the app's menu:

- **Track feature usage**, a check item: turns tracking on or off. The choice is kept in
  `<data folder>/feature-tracking/settings.json` (`userData` in Electron, `app_data_dir()` in
  Tauri) and holds across restarts. Tracking is on by default, and a missing or corrupt file
  means on. The file is replaced whole on each save and never read or written through a link.
  While tracking is off, the main process (Electron) or the Rust side (Tauri) drops every record
  before the writer, whatever a window's own `enabled` says, so nothing is written.
- **Export usage data…**: asks the save dialog where to write, then writes the `Sink`'s
  `export()` zip there: every run file, in the log folder and in `sent/`, including the current
  run so far. It is a copy: nothing is moved or removed. The suggested name is
  `usage-data-<UTC date>.zip`.
- **Reveal usage data**: shows the log folder in the file manager, with the run file being
  written selected when there is one (`shell.showItemInFolder` in Electron,
  `reveal_item_in_dir` in Tauri). On macOS the log folder is under the hidden `~/Library`.

None of them is on IPC or a Tauri command: a page cannot export, reveal, change the setting or
name a path. The save path comes only from the dialog, in the main process or on the Rust side.

In Electron, `createTrackingControls` takes Electron's `dialog` and `shell` as arguments, like
the other main-process modules:

```ts
import { app, dialog, ipcMain, Menu, shell, type MenuItemConstructorOptions } from 'electron';
import { createTrackingControls } from './feature-tracking/electron/controls.ts';
import { setupTrackingMain, trustOrigins } from './feature-tracking/electron/main.ts';

const { writer, setting } = setupTrackingMain({ app, ipcMain, isTrustedSender: trustOrigins('app://main') });
const controls = createTrackingControls({ writer, setting, dialog, shell, defaultFolder: app.getPath('downloads') });
// The app's own menus, such as `{ role: 'fileMenu' }` and `{ role: 'editMenu' }`.
const appMenu: MenuItemConstructorOptions[] = [];
app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([...appMenu, { label: 'Usage data', submenu: controls.menuItems() }]));
});
```

A failed export or reveal from the menu goes to `onError`. Main-process trackers made with
`createTracker` pass `enabled: setting.enabled`.

In Tauri, `setup_tracking` opens the setting and keeps it in managed state as
`Arc<TrackingSetting>`. `usage_data_menu(app.handle())` builds the "Usage data" submenu and
handles its three items (see [Tauri wiring](#tauri-wiring)); call it once, after
`setup_tracking`. It uses the dialog and opener plugins from Rust only, so the webview needs no
permission for either. A failed export or reveal goes to `on_error`.

## Template version header

The first line of every template file is its template version header:

```text
// feature-tracking template: <path> v<version>
```

`<path>` is the file's path inside this folder, such as `electron/writer.ts`. Rust templates
carry the same header as a `//` comment, with their template path (`tauri-rust/writer.rs`) even
though setup copies them to `src-tauri/src/feature_tracking/writer.rs`. `<version>` is a
positive integer, raised whenever the file changes in a way an app's copy should pick up. The
setup script compares the header of an app's copy with the header here to tell when the copy is
out of date, and replaces an older copy only when the user agrees.
The header version is separate from the record format version `v`.

## Sequence numbers

The analysis treats (`install`, `run`, `seq`) as a record's key. In Electron the main-process
writer owns `seq`, and in Tauri the Rust writer does: it stamps every record with its own
per-run count and ignores the number a window's tracker sent, so any number of windows (and,
in Tauri, Rust-side `track` calls) can track in one run.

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

## Testing the Rust writer

The Rust templates that need no Tauri (every `tauri-rust/` file except `commands.rs`, `menu.rs` and
`mod.rs`) have their own cargo test in `template-tests/tauri-writer`. It covers the same behaviours
as the Electron writer's tests, plus record parsing, install ids, the origin check, `Tracking`, the
tracking setting and the export and reveal logic of the controls. It runs outside `npm test`, so the
repo's test suite needs no Rust toolchain. Run it from the repo root:

```sh
cargo test --manifest-path skills/feature-tracking/template-tests/tauri-writer/Cargo.toml
```

The tests that need a symbolic link or junction cannot run where the OS refuses to make one, such
as Windows without the privilege for file links. libtest has no skip, so such a test passes having
checked nothing, and prints a `SKIPPED <test>: ...` line to say so. Set `FT_REQUIRE_LINKS=1` to make
it fail instead, on a machine that must run them all.

`commands.rs` and `menu.rs` need the `tauri` crate, so the cargo test leaves them out. They were
type-checked with `cargo check` against `tauri` 2.13.1, `uuid` 1.29.3, `tauri-plugin-dialog` 2.9.0
and `tauri-plugin-opener` 2.7.3 when written; nothing in this repo checks them again. Building a
Tauri app with it, as in [Tauri wiring](#tauri-wiring), does.

## Shared run-file fixtures

`template-tests/fixtures/` holds run files in the v1 record format. The fixture test checks
that the Electron writer writes exactly the bytes of the Electron fixture for the same records.
The Tauri fixture (the one whose records say `runtime: "tauri"`) was recorded by the Rust
writer: the cargo test in `tauri-writer/tests/fixture.rs` produces it through `Tracking` and
checks it still matches byte for byte. To record it again after a deliberate change, run that
test with `FEATURE_TRACKING_RECORD_FIXTURE=1` set and commit the new file.
`template-tests/analyse-crosscheck.test.mjs` runs the real analyse script over both fixtures,
and over a run file the core and Electron writer produce in the test, and checks every record
is read.
