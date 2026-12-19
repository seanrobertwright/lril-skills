// feature-tracking template: tauri-rust/menu.rs v1
//! The in-app controls as a "Usage data" submenu, kept thin: what the items do lives in
//! `controls.rs` and `setting.rs`, which are tested without Tauri. This file uses the `tauri`
//! crate (v2) and the dialog and opener plugins, called from Rust only.
//!
//! - "Track feature usage" is a check item that turns the persisted setting on or off.
//! - "Export usage data…" asks the save dialog where to write and writes the export zip there:
//!   every run file, including `sent/` and the current run so far. Nothing is moved or removed.
//! - "Reveal usage data" shows the log folder in the file manager with `reveal_item_in_dir` (on
//!   macOS `~/Library` is hidden otherwise).
//!
//! None of these is a command: the webview cannot export, reveal, or name a path. The save path
//! comes only from the dialog. Failures go to the `Tracking`'s `on_error`.

use std::sync::Arc;

use tauri::menu::{CheckMenuItem, MenuEvent, MenuItem, Submenu};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use super::clock::now_ms;
use super::controls::{export_file_name, reveal_target, write_export};
use super::setting::TrackingSetting;
use super::tracking::Tracking;

pub const TOGGLE_ID: &str = "feature-tracking.enabled";
pub const EXPORT_ID: &str = "feature-tracking.export";
pub const REVEAL_ID: &str = "feature-tracking.reveal";

/// The "Usage data" submenu, for the app to add to its menu. Call it after `setup_tracking`, and
/// once: it registers the handler for its three items.
pub fn usage_data_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let enabled = app.state::<Arc<TrackingSetting>>().enabled();
    let toggle = CheckMenuItem::with_id(app, TOGGLE_ID, "Track feature usage", true, enabled, None::<&str>)?;
    let export = MenuItem::with_id(app, EXPORT_ID, "Export usage data…", true, None::<&str>)?;
    let reveal = MenuItem::with_id(app, REVEAL_ID, "Reveal usage data", true, None::<&str>)?;
    let checkbox = toggle.clone();
    app.on_menu_event(move |app, event| on_menu_event(app, &event, &checkbox));
    Submenu::with_items(app, "Usage data", true, &[&toggle, &export, &reveal])
}

fn on_menu_event<R: Runtime>(app: &AppHandle<R>, event: &MenuEvent, toggle: &CheckMenuItem<R>) {
    let id = event.id().as_ref();
    if id == TOGGLE_ID {
        let setting = app.state::<Arc<TrackingSetting>>();
        // The check item has already flipped itself when the event arrives.
        let on = toggle.is_checked().unwrap_or_else(|_| !setting.enabled());
        if let Err(e) = setting.set_enabled(on) {
            app.state::<Tracking>().report(&e);
        }
    } else if id == EXPORT_ID {
        export_usage_data(app);
    } else if id == REVEAL_ID {
        let tracking = app.state::<Tracking>();
        let result = reveal_target(&tracking)
            .and_then(|path| app.opener().reveal_item_in_dir(&path).map_err(|e| format!("feature-tracking: {e}")));
        if let Err(e) = result {
            tracking.report(&e);
        }
    }
}

/// Asks where to save without blocking the event loop, then writes the zip there.
fn export_usage_data<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    app.dialog()
        .file()
        .set_title("Export usage data")
        .set_file_name(export_file_name(now_ms()))
        .add_filter("Zip", &["zip"])
        .save_file(move |picked| {
            let Some(picked) = picked else { return };
            let tracking = handle.state::<Tracking>();
            let result = picked
                .into_path()
                .map_err(|e| format!("feature-tracking: {e}"))
                .and_then(|path| write_export(&tracking, &path));
            if let Err(e) = result {
                tracking.report(&e);
            }
        });
}
