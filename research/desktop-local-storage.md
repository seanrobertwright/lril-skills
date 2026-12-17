# Local JSONL telemetry storage for Tauri v2 and Electron desktop apps

Research for a Claude Code skill that adds feature-usage telemetry to desktop
apps. In Mode 1, each user's machine writes events as JSONL to a local file.
A small, known group of users later sends that file back to the developer.

This file collects facts only. It makes no decision. Every factual claim cites
a primary source: official Tauri, Electron, Node.js or Rust docs, the plugin's
own repository, or a standards body. Lines marked **Inference** are reasoning
drawn from the cited facts. No source states them.

Sources were read on 2026-12-17.

## 1. Per-user app-data and log directories

### Tauri v2

Tauri resolves paths from the `identifier` in `tauri.conf.json`. The
`app > appDirectoriesOverride` config can override them.
([JS path API](https://v2.tauri.app/reference/javascript/api/namespacepath/),
[Rust `PathResolver`](https://docs.rs/tauri/latest/tauri/path/struct.PathResolver.html))

| API (JS / Rust) | Windows | macOS | Linux |
| --- | --- | --- | --- |
| `appDataDir()` / `app_data_dir()` | `{FOLDERID_RoamingAppData}\{identifier}` | `~/Library/Application Support/{identifier}` | `$XDG_DATA_HOME/{identifier}` or `~/.local/share/{identifier}` |
| `appLocalDataDir()` / `app_local_data_dir()` | `{FOLDERID_LocalAppData}\{identifier}` | `~/Library/Application Support/{identifier}` | same as `appDataDir` |
| `appLogDir()` / `app_log_dir()` | `{FOLDERID_LocalAppData}\{identifier}\logs` | `~/Library/Logs/{identifier}` | `$XDG_DATA_HOME/{identifier}/logs` or `~/.local/share/{identifier}/logs` |

Sources: [JS path API](https://v2.tauri.app/reference/javascript/api/namespacepath/),
[Rust `PathResolver`](https://docs.rs/tauri/latest/tauri/path/struct.PathResolver.html).

- In Rust, import the `Manager` trait and call `app.path()` to get the
  resolver, for example `app.path().app_log_dir()?` inside `setup`.
  ([docs.rs `PathResolver`](https://docs.rs/tauri/latest/tauri/path/struct.PathResolver.html))
- On Windows and Linux, `app_local_data_dir` is also the default data
  directory of the webviews.
  ([docs.rs `PathResolver`](https://docs.rs/tauri/latest/tauri/path/struct.PathResolver.html))
- The JS `@tauri-apps/plugin-fs` APIs take a `baseDir` option, such as
  `BaseDirectory.AppLog` or `BaseDirectory.AppData`, and resolve paths relative
  to it. ([fs plugin](https://v2.tauri.app/plugin/file-system/))

### Electron

| `app.getPath(name)` | Windows | macOS | Linux |
| --- | --- | --- | --- |
| `appData` | `%APPDATA%` | `~/Library/Application Support` | `$XDG_CONFIG_HOME` or `~/.config` |
| `userData` | `appData` + app name | `appData` + app name | `appData` + app name |
| `logs` | inside `userData` | `~/Library/Logs/{app name}` | inside `userData` |

Source: [Electron `app` API](https://www.electronjs.org/docs/latest/api/app).
The `logs` row reflects the documented defaults of `app.setAppLogsPath()`.
Calling `getPath('logs')` before `setAppLogsPath()` creates a default log
directory. ([Electron `app` API](https://www.electronjs.org/docs/latest/api/app))

- `sessionData` points to `userData` by default. Chromium stores
  localStorage, cookies and similar data there.
  ([Electron `app` API](https://www.electronjs.org/docs/latest/api/app))
- electron-log's default file locations are
  `%USERPROFILE%\AppData\Roaming\{app name}\logs\main.log` on Windows,
  `~/Library/Logs/{app name}/main.log` on macOS, and
  `~/.config/{app name}/logs/main.log` on Linux.
  ([electron-log README](https://github.com/megahertz/electron-log))
- The electron-log file transport docs warn that `app.getPath('logs')` may not
  be stable across Electron versions.
  ([electron-log file transport](https://github.com/megahertz/electron-log/blob/master/docs/transports/file.md))

### Differences that matter

- **Inference:** On Windows, Tauri's log dir is under Local AppData, which does
  not roam. Electron's `userData` and `logs` are under Roaming `%APPDATA%`.
  Both facts come from the tables above.
- **Inference:** On Linux, Electron puts logs under `~/.config`, while Tauri
  puts them under `~/.local/share`. On macOS, both use `~/Library/Logs/...`.
- On macOS, the user's Library folder is hidden in Finder. Holding Option while
  opening the Go menu shows it. Go > Go to Folder also accepts a typed path.
  ([Apple Support: Go directly to a specific folder](https://support.apple.com/guide/mac-help/go-directly-to-a-specific-folder-on-mac-mchlp1236/mac))

## 2. Appending JSONL safely

### OS-level semantics (applies to both stacks)

- POSIX `write()`: when `O_APPEND` is set, "the file offset shall be set to the
  end of the file prior to each write", with no intervening file modification
  between the seek and the write. The `{PIPE_BUF}` non-interleaving guarantee
  appears in the pipe and FIFO rules, not in the regular-file rules.
  ([POSIX `write`](https://pubs.opengroup.org/onlinepubs/9799919799/functions/write.html))
- Windows: Microsoft's append sample opens the file with
  `FILE_APPEND_DATA | FILE_GENERIC_READ` and `FILE_SHARE_READ`. It calls
  `SetFilePointer(..., FILE_END)` and wraps each write in
  `LockFile`/`UnlockFile`, so another thread or process with a duplicate handle
  cannot touch the region mid-write.
  ([Win32: Appending one file to another](https://learn.microsoft.com/en-us/windows/win32/fileio/appending-one-file-to-another-file))

### Rust (Tauri core)

- `OpenOptions::append(true)` guarantees each write lands at the current end of
  file, "even when there are other processes or threads appending to the same
  file". The docs also say this "does not necessarily guarantee that data
  appended by different processes or threads does not interleave." A
  `write()` may write only part of the data. If you rely on one write per
  record, "make sure that all data that belongs together is written in one
  operation", for example by concatenating strings first.
  ([`OpenOptions`](https://doc.rust-lang.org/std/fs/struct.OpenOptions.html))
- `append` does not create the file on its own. Pair it with `.create(true)`.
  ([`OpenOptions`](https://doc.rust-lang.org/std/fs/struct.OpenOptions.html))
- `File` does not buffer. The docs suggest `BufWriter` for many small writes.
  ([`File`](https://doc.rust-lang.org/std/fs/struct.File.html))
  **Inference:** a `BufWriter` decides when to flush, so one record can be
  split across underlying `write` calls. That works against the
  one-write-per-record advice above.
- Crash safety: `sync_all` flushes content and metadata to disk. `sync_data`
  may skip metadata. Dropping a `File` silently ignores close errors, and
  dropping does not block until data reaches the filesystem.
  ([`File`](https://doc.rust-lang.org/std/fs/struct.File.html))
- Locking: `File::lock`, `try_lock`, `lock_shared` and `unlock` are stable
  since Rust 1.89.0. They map to `flock(LOCK_EX)` on Unix and `LockFileEx` on
  Windows. The lock "may be advisory or mandatory".
  ([`File`](https://doc.rust-lang.org/std/fs/struct.File.html))
- Process model: a Tauri app has one Core process, "the only component with
  full access to the operating system". It "routes all Inter-Process
  Communication through the Core process". Webviews run in separate processes.
  ([Tauri process model](https://v2.tauri.app/concept/process-model/))
  **Inference:** events from every window can be sent to a Rust command, which
  makes the Core the single in-process writer. A mutex there serialises writes
  within the process. Cross-process safety is only needed if two app instances
  run at once.
- The single-instance plugin ensures "a single instance of your tauri app is
  running at a time". A second launch closes and calls the `init` callback with
  `app`, `args` and `cwd`.
  ([single-instance plugin](https://v2.tauri.app/plugin/single-instance/))
- Writing from JS instead: `@tauri-apps/plugin-fs` `open()` accepts
  `{ append: true }`, which has the same effect as
  `{ write: true, append: true }`. Writes need a permission plus an `allow`
  scope, for example `fs:allow-applog-write` with `$APPLOG/*`. "Permissions
  alone do not grant a scope", and the default permission set grants read but
  not write access to AppLog.
  ([fs plugin](https://v2.tauri.app/plugin/file-system/))

### Node.js (Electron main process)

- `fs.appendFile` and `fs.appendFileSync` append and create the file if it does
  not exist. The default `flag` is `'a'`. The `flush` option (added in v21.1.0
  and v20.10.0) flushes the descriptor before closing. Its default is `false`.
  `path` may be an fd that is already open for appending, and that fd is not
  closed automatically.
  ([Node `fs`](https://nodejs.org/api/fs.html))
- `fs.createWriteStream` defaults to flag `'w'`, which truncates, so appending
  needs `flags: 'a'`. Its `flush` option was added in v21.0.0 and v20.10.0 and
  defaults to `false`. ([Node `fs`](https://nodejs.org/api/fs.html))
- "It is unsafe to use `filehandle.write()` multiple times on the same file
  without waiting for the promise to be fulfilled (or rejected). For this
  scenario, use `filehandle.createWriteStream()`."
  ([Node `fs`](https://nodejs.org/api/fs.html))
- `fs.fsync` and `filehandle.sync()` request that "all data for the open file
  descriptor is flushed to the storage device". The behaviour is OS and device
  specific. `datasync()` does not flush metadata.
  ([Node `fs`](https://nodejs.org/api/fs.html))
- On Linux, positional writes are ignored in append mode, and the kernel always
  appends. ([Node `fs`](https://nodejs.org/api/fs.html))
- On Windows, `O_APPEND` is among the open flags that are available.
  ([Node `fs`](https://nodejs.org/api/fs.html))
- Process model: there is "a single main process". Each `BrowserWindow` gets
  its own renderer process. Renderers have "no direct access to require or
  other Node.js APIs" by default. Preload scripts plus `contextBridge` expose
  APIs safely. `UtilityProcess` can spawn more child processes.
  ([Electron process model](https://www.electronjs.org/docs/latest/tutorial/process-model))
  **Inference:** renderers send events over IPC to the main process, which is
  the single writer.
- `app.requestSingleInstanceLock()` returns `false` when another instance
  already holds the lock. Instances that share a `userData` dir (and, on
  Windows, the same executable name) share the lock.
  ([Electron `app` API](https://www.electronjs.org/docs/latest/api/app))

## 3. Rotation, size caps, and existing plugins

### tauri-plugin-log (Tauri v2)

- Targets: `Stdout`, `Stderr`, `Webview`, `LogDir { file_name }`,
  `Folder { path, file_name }` and `Dispatch(fern::Dispatch)`. The file name
  defaults to the app's package name.
  ([plugin source](https://raw.githubusercontent.com/tauri-apps/plugins-workspace/v2/plugins/log/src/lib.rs))
- By default, it logs to stdout and to a file in the app log directory.
  ([logging plugin docs](https://v2.tauri.app/plugin/logging/))
- `DEFAULT_MAX_FILE_SIZE` is `40_000` bytes. `RotationStrategy` has the
  variants `KeepAll`, `KeepOne` (the default) and `KeepSome(usize)`. `KeepOne`
  deletes the current file and starts a new one. `KeepAll` and `KeepSome`
  rename the full file to `<name>_<date>.log`, adding a counter if the name is
  taken. `KeepSome` also prunes older files.
  ([plugin source](https://raw.githubusercontent.com/tauri-apps/plugins-workspace/v2/plugins/log/src/lib.rs))
- The plugin docs say that by default the log file is discarded when it reaches
  the maximum size. They show an example with `max_file_size(50_000)` and
  `RotationStrategy::KeepAll`.
  ([logging plugin docs](https://v2.tauri.app/plugin/logging/))
- The default line format is `DATE[TARGET][LEVEL] MESSAGE`. Timestamps are in
  UTC by default, and `TimezoneStrategy::UseLocal` changes that.
  `Builder::format` and `Target::format` take a custom closure
  (`Fn(FormatCallback, &Arguments, &Record)`). `clear_format` removes the
  default format. ([logging plugin docs](https://v2.tauri.app/plugin/logging/),
  [plugin source](https://raw.githubusercontent.com/tauri-apps/plugins-workspace/v2/plugins/log/src/lib.rs))
- By default, the plugin registers itself as the global `log` crate logger
  (`log::set_boxed_logger`). `skip_logger` and `split()` avoid that. A
  per-target `filter` can reject records.
  ([plugin source](https://raw.githubusercontent.com/tauri-apps/plugins-workspace/v2/plugins/log/src/lib.rs))
  **Inference:** a dedicated events target would receive log records from every
  crate unless a filter restricts it, for example to one `log` target name. A
  custom format closure that emits only the message would yield JSONL lines.
  That would need verifying in a prototype.
- Frontend log commands are blocked until a capability grants them, for
  example `log:default`. ([logging plugin docs](https://v2.tauri.app/plugin/logging/))

### electron-log

- File transport: `maxSize` defaults to 1048576 bytes (1 MB), and 0 disables
  rotation. The default `archiveLogFn` renames the file to `*.old.log`, such as
  `main.old.log`, which keeps one old file. A custom `archiveLogFn` "should
  remove old file synchronously".
  ([file transport docs](https://github.com/megahertz/electron-log/blob/master/docs/transports/file.md))
- `sync` defaults to `true`, so writes are synchronous. The default
  `writeOptions` are UTF-8 encoding, append mode and mode `0o666`. The
  `resolvePathFn` option chooses the path, and directories are created
  automatically.
  ([file transport docs](https://github.com/megahertz/electron-log/blob/master/docs/transports/file.md))
- `format` takes a string template or a function that receives
  `FormatParams` and returns `any[]`. The docs do not say whether JSON-lines
  output is supported.
  ([file transport docs](https://github.com/megahertz/electron-log/blob/master/docs/transports/file.md))
- Renderer logs reach the main process over IPC after `log.initialize()`.
  Utility-process logs "aren't sent to the main process automatically".
  `log.create({ logId })` makes separate logger instances, and each must be
  configured on its own. ([electron-log README](https://github.com/megahertz/electron-log))
- The docs do not address several processes writing the same file.
  ([file transport docs](https://github.com/megahertz/electron-log/blob/master/docs/transports/file.md))

### Hand-rolled pattern (no plugin)

**Inference** from the Rust and Node facts above:

- Check the file size before each append.
- When the size would pass the cap, rename the file to a dated or `.1` name and
  start a new one.
- Keep N files, which mirrors `KeepSome` and `archiveLogFn`.

Both plugins are built around log levels and a text line format. Neither
documents a schema for structured events.

## 4. Locating and exporting the file

### Tauri v2

- `@tauri-apps/plugin-opener`:
  - `revealItemInDir(path: string | string[])` will "Reveal a path with the
    system's default explorer". It is unsupported on Android and iOS.
  - `openPath(path, openWith?)` opens a path with the default app.
  - Sources: [opener JS reference](https://v2.tauri.app/reference/javascript/opener/),
    [opener plugin](https://v2.tauri.app/plugin/opener/)
- Permissions:
  - `opener:allow-reveal-item-in-dir` is in the default set.
  - `openPath` needs `opener:allow-open-path` with an `allow` path scope, such
    as `$APPDATA/file`.
  - Rust: `app.opener().open_path(...)` through the `OpenerExt` trait.
  - Source: [opener plugin](https://v2.tauri.app/plugin/opener/)
- Exporting a copy: `@tauri-apps/plugin-dialog` `save()` returns the chosen
  path. In Rust, `app.dialog().file().blocking_save_file()` returns `None` if
  the dialog was closed. `dialog:allow-save` is in the default set.
  ([dialog plugin](https://v2.tauri.app/plugin/dialog/))

### Electron

- `shell.showItemInFolder(fullPath)` will "Show the given file in a file
  manager. If possible, select the file."
- `shell.openPath(path)` resolves to an error string, or to `""` on success.
- `shell` works in the main process and in non-sandboxed renderers only.
- Source: [Electron `shell`](https://www.electronjs.org/docs/latest/api/shell)
- `dialog.showSaveDialog([window, ]options)` is main-process only. It resolves
  to `{ canceled, filePath }`. `defaultPath` falls back to Downloads, or to home
  when Downloads does not exist.
  ([Electron `dialog`](https://www.electronjs.org/docs/latest/api/dialog))

### For a non-technical user

**Inference:** a menu item such as "Show telemetry file" (reveal-in-folder) or
"Export telemetry…" (save dialog plus copy) avoids asking users to browse to
hidden folders such as macOS `~/Library`
([Apple Support](https://support.apple.com/guide/mac-help/go-directly-to-a-specific-folder-on-mac-mchlp1236/mac))
or `%LOCALAPPDATA%`.

## Open questions this research did not settle

- Whether a tauri-plugin-log custom `format` closure plus a target `filter`
  gives clean JSONL with no prefix. This needs a prototype.
- Whether an electron-log `format` function can emit raw JSON lines.
- The exact Windows interleaving guarantees for `FILE_APPEND_DATA` writes from
  separate processes. The Microsoft sample used explicit `LockFile`.
- The Node "File system flags" table entries for `'a'` and `'as'`. Those parts
  of the [Node `fs` page](https://nodejs.org/api/fs.html) were not retrieved.
