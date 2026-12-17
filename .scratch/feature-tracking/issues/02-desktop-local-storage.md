# Where and how do desktop apps write a local event log?

Labels: wayfinder:research
Status: closed
Assignee: research subagent
Blocked by: none
Map: [Feature Tracking skill](../MAP.md)

## Question

For Tauri (v2) and Electron: the conventional per-user app-data directory on Windows, macOS and Linux; how to append JSONL safely from Rust and from JS (concurrency, crash safety, flush); rotation and size-cap patterns; and how a developer or a group member would locate and export the file.

## Context

Findings: `research/desktop-local-storage.md` in the repo root.

## Resolution

Findings are in `research/desktop-local-storage.md` in the repo root. Gist:

- **Folders.** Tauri v2 `appLogDir()` gives a per-user log folder: Local AppData on Windows (does not roam), `~/Library/Logs/{id}` on macOS, `~/.local/share/{id}/logs` on Linux. Electron `app.getPath('logs')` uses Roaming AppData on Windows and `~/.config` on Linux.
- **Safe appends.** Open the file in append mode and write each JSONL record with one write (`write_all` in Rust, flag `'a'` in Node). Turn on flush explicitly where crash safety matters. Make the Tauri Core or the Electron main process the only writer, with windows sending events to it over IPC, and use a single-instance lock so two copies of the app don't both write.
- **Existing log plugins** (tauri-plugin-log, electron-log) are built around log levels and text lines. Neither documents structured events. Whether they can emit clean JSONL is unproven and needs a quick prototype if the build-or-adopt decision leans that way.
- **Export.** Both stacks can reveal the file in its folder (`revealItemInDir`, `shell.showItemInFolder`) and offer a save dialog. macOS hides `~/Library`, so an in-app reveal or export menu item matters.
