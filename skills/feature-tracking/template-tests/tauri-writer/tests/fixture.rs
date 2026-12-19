//! The recorded Tauri fixtures. This test produces a run file through `Tracking`, the way a
//! Tauri app does (records from the webview over `append`, and Rust-side `track` calls), and the
//! usage-data export zip of it, and checks both are byte for byte the committed fixtures that
//! `template-tests/analyse-crosscheck.test.mjs` runs the real analyse script over.
//!
//! To record the fixtures again after a deliberate change to the writer, run
//! `FEATURE_TRACKING_RECORD_FIXTURE=1 cargo test --test fixture` and commit the new files.

mod support;

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use feature_tracking_tauri_writer_tests::tracking::{Tracking, TrackingOptions};
use serde_json::json;
use support::*;

const INSTALL_ID: &str = "3f2c9a1e-7d4b-4e8a-9c21-5b6f0a1d2e3c";
const RUN_ID: &str = "5a7e1b2c-3d4f-4a6b-8c9d-0e1f2a3b4c5d";
const PAGE: &str = "http://tauri.localhost/index.html";

fn fixture_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("fixtures").join(format!("events-2026-12-18-{RUN_ID}.jsonl"))
}

fn export_fixture_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("fixtures").join(format!("export-{RUN_ID}.zip"))
}

#[test]
fn the_rust_writer_produces_the_recorded_tauri_fixture() {
    let logs = TempDir::new("ft-rust-fixture-logs");
    let data = TempDir::new("ft-rust-fixture-data");
    let mut ids = vec![RUN_ID.to_string(), INSTALL_ID.to_string()];
    // 14:03:20.000 is the run's start; the Rust-side track calls take the later times.
    let times = Mutex::new(vec![1_797_602_606_500_i64, 1_797_602_602_418, 1_797_602_600_000]);
    let tracking = Tracking::start(TrackingOptions {
        log_dir: logs.path().to_path_buf(),
        data_dir: data.path().to_path_buf(),
        app_version: "0.4.0".to_string(),
        os: "windows 11".to_string(),
        dev: false,
        trusted_origins: vec!["http://tauri.localhost".to_string()],
        enabled: Box::new(|| true),
        random_id: Box::new(move || ids.pop().unwrap()),
        now: Box::new(move || times.lock().unwrap().pop().unwrap()),
        max_bytes: None,
        on_error: Box::new(|e: &str| panic!("unexpected error: {e}")),
    })
    .unwrap();

    // From the webview, with whatever session fields and seq it sent; the core stamps its own.
    let from_webview = |ts: &str, name: &str, props: serde_json::Value| {
        json!({ "v": 1, "ts": ts, "seq": 1, "name": name, "props": props, "install": "x", "run": "x",
                "app": "x", "os": "x", "runtime": "web", "dev": true })
    };
    tracking.append_from(PAGE, &from_webview("2026-12-18T14:03:20.001Z", "app.opened", json!({})));
    tracking.append_from(PAGE, &from_webview("2026-12-18T14:03:21.250Z", "export.started", json!({ "format": "pdf" })));
    // From Rust code: not checked against the plan, so the undeclared event is kept.
    tracking.set_user(Some("sam")).unwrap();
    tracking.track("export.finished", json!({ "format": "pdf", "ms": 412, "ok": true }));
    tracking.track("nobody.declared-this", json!({ "label": "café ✓" }));
    tracking.close();

    let produced = fs::read(tracking.current_file()).unwrap();
    assert!(tracking.current_file().ends_with(format!("events-2026-12-18-{RUN_ID}.jsonl")));
    if std::env::var_os("FEATURE_TRACKING_RECORD_FIXTURE").is_some() {
        fs::write(fixture_path(), &produced).unwrap();
    }
    let recorded = fs::read(fixture_path()).expect("the recorded fixture; record it with FEATURE_TRACKING_RECORD_FIXTURE=1");
    assert_eq!(String::from_utf8(produced).unwrap(), String::from_utf8(recorded).unwrap());

    // The export zip is deterministic: entries are stored and carry a fixed date.
    let exported = tracking.export().unwrap();
    if std::env::var_os("FEATURE_TRACKING_RECORD_FIXTURE").is_some() {
        fs::write(export_fixture_path(), &exported).unwrap();
    }
    let recorded_zip = fs::read(export_fixture_path()).expect("the recorded export; record it with FEATURE_TRACKING_RECORD_FIXTURE=1");
    assert!(exported == recorded_zip, "the export zip differs from the recorded fixture");
}
