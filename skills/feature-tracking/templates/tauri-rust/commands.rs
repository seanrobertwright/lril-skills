// feature-tracking template: tauri-rust/commands.rs v2
//! The Tauri glue, kept thin: everything it calls lives in `tracking.rs`, which is tested without
//! Tauri. It and `menu.rs` are the only files that use the `tauri` crate (v2); it is the only one
//! that uses `uuid`.
//!
//! - `setup_tracking(app.handle(), options)`, in the builder's `setup` hook, opens the persisted
//!   tracking setting from `app_data_dir()`, starts the run's `Tracking` with `app_log_dir()` as
//!   the log folder and the setting as its off switch, and puts both in managed state:
//!   `Tracking` and `Arc<TrackingSetting>`.
//! - The webview gets two commands only: `feature_tracking_session` and
//!   `feature_tracking_append`. Register exactly these with `tauri::generate_handler!`. Each
//!   passes the calling webview's URL to `Tracking`, which refuses any page whose origin is not
//!   one of `trusted_origins`.
//! - `finished`, `mark_sent` and `export` are not commands. Call them on
//!   `app.state::<Tracking>()` from Rust code, such as the "Export usage data" menu item in
//!   `menu.rs`. The setting is not a command either.

use std::sync::Arc;

use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime, State, Webview};

use super::clock::now_ms;
use super::session::Session;
use super::setting::TrackingSetting;
use super::tracking::{Tracking, TrackingOptions};

pub struct SetupOptions {
    /// The origins of the app's own pages, compared exactly. Production builds load
    /// `tauri://localhost` (macOS, Linux) or `http://tauri.localhost` (Windows); add the dev
    /// server's origin, such as `http://localhost:1420`, for development builds.
    pub trusted_origins: Vec<String>,
    /// The `os` value records carry. Defaults to the platform name, such as `windows`.
    pub os: Option<String>,
    /// The size cap of one run-file part, in bytes. Defaults to 4 MiB.
    pub max_bytes: Option<u64>,
    /// Where refused records and write failures are reported. Defaults to standard error.
    pub on_error: Option<Box<dyn Fn(&str) + Send + Sync>>,
}

/// Starts tracking for this run and puts the `Tracking` and the `Arc<TrackingSetting>` in
/// managed state. While the setting is off, nothing is written.
pub fn setup_tracking<R: Runtime>(app: &AppHandle<R>, options: SetupOptions) -> Result<(), String> {
    let paths = app.path();
    let log_dir = paths.app_log_dir().map_err(|e| format!("feature-tracking: no log folder: {e}"))?;
    let data_dir = paths.app_data_dir().map_err(|e| format!("feature-tracking: no data folder: {e}"))?;
    let setting = Arc::new(TrackingSetting::open(&data_dir));
    let switch = setting.clone();
    let tracking = Tracking::start(TrackingOptions {
        log_dir,
        data_dir,
        app_version: app.package_info().version.to_string(),
        os: options.os.unwrap_or_else(|| std::env::consts::OS.to_string()),
        dev: tauri::is_dev(),
        trusted_origins: options.trusted_origins,
        enabled: Box::new(move || switch.enabled()),
        random_id: Box::new(|| uuid::Uuid::new_v4().to_string()),
        now: Box::new(now_ms),
        max_bytes: options.max_bytes,
        on_error: options.on_error.unwrap_or_else(|| Box::new(|e: &str| eprintln!("{e}"))),
    })?;
    app.manage(tracking);
    app.manage(setting);
    Ok(())
}

/// The run's session, for the webview's tracker.
#[tauri::command]
pub fn feature_tracking_session<R: Runtime>(webview: Webview<R>, tracking: State<'_, Tracking>) -> Result<Session, String> {
    let url = webview.url().map_err(|e| format!("feature-tracking: {e}"))?;
    tracking.session_for(url.as_str())
}

/// One record from the webview. A refused record goes to `on_error`, not back to the webview.
#[tauri::command]
pub fn feature_tracking_append<R: Runtime>(webview: Webview<R>, tracking: State<'_, Tracking>, record: Value) {
    match webview.url() {
        Ok(url) => tracking.append_from(url.as_str(), &record),
        Err(_) => tracking.append_from("", &record),
    }
}
