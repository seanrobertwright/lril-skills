// feature-tracking template: tauri-rust/tracking.rs v2
//! `Tracking`: the run's session and its writer, shared by the two Tauri commands and by Rust
//! code. `commands.rs` creates one at startup and keeps it in Tauri's managed state.
//!
//! - The webview reaches it through two commands only, which call `session_for` and `append_from`, and only
//!   from a page whose origin is one of `trusted_origins`. Every record from the webview is
//!   parsed as a v1 record within `RECORD_LIMITS`; anything else, including a declared event's
//!   record that is over a size limit, is refused and reported to `on_error`. Undeclared event
//!   names are kept. Only the record's `ts`, `name`, `props` and `user` are kept: `install`,
//!   `run`, `app`, `os`, `runtime` and `dev` come from this session, and the writer stamps `seq`.
//! - Rust code records events with `track`. These calls are not type-checked against the plan,
//!   so an event the plan does not declare is kept. Like the webview's records, they go through
//!   the same parsing and limits, and a refused one goes to `on_error`. `track` never panics.
//! - `enabled` is the off switch for every record, the webview's and Rust code's alike: while it
//!   returns false, nothing is written. `setup_tracking` wires it to the persisted setting
//!   (`setting.rs`).
//! - `finished`, `mark_sent` and `export` are not commands. The "Export usage data" menu item
//!   (`menu.rs`) and any later uploader run on the Rust side and call them here.

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use serde_json::Value;

use super::clock::utc_timestamp;
use super::record::{flat_props, parse_record, LogRecord, Runtime, RECORD_LIMITS, RECORD_VERSION};
use super::session::{start_session, Session};
use super::trust::TrustedOrigins;
use super::writer::{Batch, RunWriter, RunWriterOptions};

pub struct TrackingOptions {
    /// The per-user log folder: `app.path().app_log_dir()`.
    pub log_dir: PathBuf,
    /// The app's data folder: `app.path().app_data_dir()`. The install id is kept in
    /// `<data_dir>/feature-tracking/install-id`.
    pub data_dir: PathBuf,
    /// The app's version, as records carry it in `app`.
    pub app_version: String,
    /// The `os` value records carry, such as `windows 11`.
    pub os: String,
    /// Whether this is a development build.
    pub dev: bool,
    /// The origins of the app's own pages, for example `tauri://localhost`,
    /// `http://tauri.localhost` and, in development, the dev server's origin. At least one.
    pub trusted_origins: Vec<String>,
    /// The off switch for every record, from the webview or Rust code, checked on every call.
    pub enabled: Box<dyn Fn() -> bool + Send + Sync>,
    /// A new lowercase UUID on each call. Used at start for the install id and the run id.
    pub random_id: Box<dyn FnMut() -> String + Send>,
    /// Epoch milliseconds.
    pub now: Box<dyn Fn() -> i64 + Send + Sync>,
    /// The size cap of one run-file part, in bytes. Defaults to 4 MiB.
    pub max_bytes: Option<u64>,
    /// Where refused records and write failures are reported.
    pub on_error: Box<dyn Fn(&str) + Send + Sync>,
}

pub struct Tracking {
    session: Session,
    trusted: TrustedOrigins,
    writer: Mutex<RunWriter>,
    user: Mutex<Option<String>>,
    enabled: Box<dyn Fn() -> bool + Send + Sync>,
    now: Box<dyn Fn() -> i64 + Send + Sync>,
    on_error: Box<dyn Fn(&str) + Send + Sync>,
}

const UNTRUSTED: &str = "feature-tracking: refused a message from an untrusted sender";

/// A lock that a panic elsewhere does not poison for good: the writer's state stays usable.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Tracking {
    /// Starts the run: checks the trusted origins, reads or makes the install id, makes the run
    /// id, and opens the run's writer.
    pub fn start(options: TrackingOptions) -> Result<Tracking, String> {
        let TrackingOptions { log_dir, data_dir, app_version, os, dev, trusted_origins, enabled, mut random_id, now, max_bytes, on_error } =
            options;
        let trusted = TrustedOrigins::new(&trusted_origins)?;
        if app_version.is_empty() || os.is_empty() {
            return Err("feature-tracking: app_version and os must not be empty".into());
        }
        let ids = start_session(&data_dir.join("feature-tracking").join("install-id"), &mut *random_id)?;
        let writer = RunWriter::new(RunWriterOptions { dir: log_dir, run: ids.run.clone(), started_at: now(), max_bytes })?;
        let session = Session { install: ids.install, run: ids.run, app: app_version, os, runtime: Runtime::Tauri, dev };
        Ok(Tracking { session, trusted, writer: Mutex::new(writer), user: Mutex::new(None), enabled, now, on_error })
    }

    /// Reports `error` to `on_error`, as the menu items do for a failed export or reveal.
    pub fn report(&self, error: &str) {
        (self.on_error)(error);
    }

    /// The `feature_tracking_session` command: the run's session, for a trusted page only.
    pub fn session_for(&self, sender_url: &str) -> Result<Session, String> {
        if !self.trusted.is_trusted(sender_url) {
            return Err(UNTRUSTED.into());
        }
        Ok(self.session.clone())
    }

    /// Stamps the session's fields over `record` and hands it to the writer.
    fn write(&self, record: LogRecord) -> Result<(), String> {
        let s = &self.session;
        let stamped = LogRecord {
            install: s.install.clone(),
            run: s.run.clone(),
            app: s.app.clone(),
            os: s.os.clone(),
            runtime: s.runtime,
            dev: s.dev,
            ..record
        };
        lock(&self.writer).append(&stamped)
    }

    /// The `feature_tracking_append` command: one record from the page at `sender_url`. A refusal
    /// or write failure goes to `on_error`; the webview is not told. While `enabled` returns
    /// false, a trusted page's record is dropped unread.
    pub fn append_from(&self, sender_url: &str, value: &Value) {
        let result = if self.trusted.is_trusted(sender_url) {
            if !(self.enabled)() {
                return;
            }
            parse_record(value).and_then(|record| self.write(record))
        } else {
            Err(UNTRUSTED.into())
        };
        if let Err(error) = result {
            self.report(&error);
        }
    }

    /// Records one use from Rust code, for example
    /// `tracking.track("export.finished", json!({ "format": "pdf", "ms": 412 }))`. Only flat
    /// string, number and boolean props are kept. Does nothing while `enabled` returns false.
    /// Never panics: a refused record or a write failure goes to `on_error`.
    pub fn track(&self, name: &str, props: Value) {
        if !(self.enabled)() {
            return;
        }
        let mut record = serde_json::Map::new();
        record.insert("v".into(), RECORD_VERSION.into());
        record.insert("ts".into(), utc_timestamp((self.now)()).into());
        record.insert("seq".into(), 1.into());
        record.insert("name".into(), name.into());
        record.insert("props".into(), Value::Object(flat_props(&props)));
        let s = &self.session;
        record.insert("install".into(), s.install.clone().into());
        record.insert("run".into(), s.run.clone().into());
        record.insert("app".into(), s.app.clone().into());
        record.insert("os".into(), s.os.clone().into());
        record.insert("runtime".into(), "tauri".into());
        record.insert("dev".into(), s.dev.into());
        if let Some(user) = lock(&self.user).clone() {
            record.insert("user".into(), user.into());
        }
        if let Err(error) = parse_record(&Value::Object(record)).and_then(|r| self.write(r)) {
            self.report(&error);
        }
    }

    /// Sets the optional `user` label later Rust-side records carry, or clears it with `None`.
    pub fn set_user(&self, label: Option<&str>) -> Result<(), String> {
        if let Some(l) = label {
            if l.is_empty() || l.encode_utf16().count() > RECORD_LIMITS.user_length {
                return Err(format!("feature-tracking: a user label must be 1 to {} characters", RECORD_LIMITS.user_length));
            }
        }
        *lock(&self.user) = label.map(str::to_string);
        Ok(())
    }

    /// The full path of the run-file part being written.
    pub fn current_file(&self) -> PathBuf {
        lock(&self.writer).current_file()
    }

    /// Every run file except the one being written.
    pub fn finished(&self) -> Result<Vec<Batch>, String> {
        lock(&self.writer).finished()
    }

    /// Moves a finished run file into `sent/`, found by `batch.id` only. Never deletes it.
    pub fn mark_sent(&self, batch: &Batch) -> Result<(), String> {
        lock(&self.writer).mark_sent(batch)
    }

    /// A zip of every run file, including `sent/` and the current run so far.
    pub fn export(&self) -> Result<Vec<u8>, String> {
        lock(&self.writer).export()
    }

    /// Closes the open part, for app exit. A later record reopens it.
    pub fn close(&self) {
        lock(&self.writer).close();
    }
}
