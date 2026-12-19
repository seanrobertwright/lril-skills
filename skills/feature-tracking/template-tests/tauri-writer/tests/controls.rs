//! The in-app controls' Rust side: the persisted tracking setting (`setting.rs`), the off switch
//! in `Tracking`, and the export and reveal logic in `controls.rs` that the Tauri menu glue calls.

mod support;

use std::fs;
use std::sync::{Arc, Mutex};

use feature_tracking_tauri_writer_tests::controls::{export_file_name, reveal_target, write_export};
use feature_tracking_tauri_writer_tests::setting::{TrackingSetting, SETTING_FILE};
use feature_tracking_tauri_writer_tests::tracking::{Tracking, TrackingOptions};
use serde_json::{json, Value};
use support::*;

const PAGE: &str = "tauri://localhost/index.html";

/// One launch: a `Tracking` whose off switch is the persisted setting, as `setup_tracking` wires it.
struct Launch {
    tracking: Tracking,
    setting: Arc<TrackingSetting>,
    errors: Arc<Mutex<Vec<String>>>,
}

fn launch(logs: &TempDir, data: &TempDir, run: u64, max_bytes: Option<u64>) -> Launch {
    let setting = Arc::new(TrackingSetting::open(data.path()));
    let switch = setting.clone();
    let errors = Arc::new(Mutex::new(Vec::new()));
    let sink = errors.clone();
    let mut n = 0;
    let tracking = Tracking::start(TrackingOptions {
        log_dir: logs.path().to_path_buf(),
        data_dir: data.path().to_path_buf(),
        app_version: "0.6.0".to_string(),
        os: "windows 11".to_string(),
        dev: false,
        trusted_origins: vec!["tauri://localhost".to_string()],
        enabled: Box::new(move || switch.enabled()),
        random_id: Box::new(move || {
            n += 1;
            format!("aaaaaaaa-0000-4000-8{run:03}-{n:012}")
        }),
        now: Box::new(|| STARTED),
        max_bytes,
        on_error: Box::new(move |e: &str| sink.lock().unwrap().push(e.to_string())),
    })
    .unwrap();
    Launch { tracking, setting, errors }
}

fn webview_record() -> Value {
    json!({
        "v": 1, "ts": "2026-12-18T09:31:00.000Z", "seq": 1, "name": "app.opened", "props": {},
        "install": INSTALL, "run": RUN_A, "app": "0.6.0", "os": "windows 11", "runtime": "tauri", "dev": false
    })
}

fn record_count(logs: &TempDir) -> usize {
    snapshot(logs.path()).values().map(|t| lines(t).len()).sum()
}

fn setting_folder(data: &TempDir) -> std::path::PathBuf {
    data.path().join("feature-tracking")
}

#[test]
fn the_setting_is_on_when_nothing_was_saved() {
    let data = TempDir::new("ft-setting");
    assert!(TrackingSetting::open(data.path()).enabled());
}

#[test]
fn turning_tracking_off_persists_across_restarts() {
    let data = TempDir::new("ft-setting");
    TrackingSetting::open(data.path()).set_enabled(false).unwrap();
    assert!(!TrackingSetting::open(data.path()).enabled());
    TrackingSetting::open(data.path()).set_enabled(true).unwrap();
    assert!(TrackingSetting::open(data.path()).enabled());
}

#[test]
fn saving_replaces_the_file_whole_and_leaves_no_temporary_file() {
    let data = TempDir::new("ft-setting");
    let setting = TrackingSetting::open(data.path());
    setting.set_enabled(false).unwrap();
    setting.set_enabled(true).unwrap();
    setting.set_enabled(false).unwrap();
    let names: Vec<String> =
        fs::read_dir(setting_folder(&data)).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names, vec![SETTING_FILE.to_string()]);
    let saved: Value = serde_json::from_str(&fs::read_to_string(setting_folder(&data).join(SETTING_FILE)).unwrap()).unwrap();
    assert_eq!(saved, json!({ "enabled": false }));
}

#[test]
fn a_corrupt_or_odd_setting_file_means_on() {
    for text in ["{\"enabled\": fal", "", "{\"enabled\":\"no\"}", "false"] {
        let data = TempDir::new("ft-setting");
        fs::create_dir_all(setting_folder(&data)).unwrap();
        fs::write(setting_folder(&data).join(SETTING_FILE), text).unwrap();
        assert!(TrackingSetting::open(data.path()).enabled(), "{text:?}");
    }
}

#[test]
fn a_setting_file_that_is_a_link_is_not_followed() {
    let data = TempDir::new("ft-setting");
    let elsewhere = data.path().join("elsewhere.json");
    fs::write(&elsewhere, "{\"enabled\":false}").unwrap();
    fs::create_dir_all(setting_folder(&data)).unwrap();
    if !link_file(&elsewhere, &setting_folder(&data).join(SETTING_FILE)) {
        return;
    }
    assert!(TrackingSetting::open(data.path()).enabled());
}

#[test]
fn saving_through_a_setting_folder_that_is_a_link_is_refused() {
    let data = TempDir::new("ft-setting");
    let elsewhere = TempDir::new("ft-elsewhere");
    if !link_dir(elsewhere.path(), &setting_folder(&data)) {
        return;
    }
    let setting = TrackingSetting::open(data.path());
    assert!(setting.set_enabled(false).unwrap_err().contains("link"));
    assert!(!setting.enabled(), "the choice still holds for this run");
    assert_eq!(fs::read_dir(elsewhere.path()).unwrap().count(), 0);
}

#[test]
fn no_record_reaches_the_writer_while_tracking_is_off() {
    let logs = TempDir::new("ft-logs");
    let data = TempDir::new("ft-data");
    let l = launch(&logs, &data, 1, None);
    l.setting.set_enabled(false).unwrap();
    l.tracking.append_from(PAGE, &webview_record());
    l.tracking.track("export.finished", json!({}));
    assert_eq!(record_count(&logs), 0);
    assert!(l.errors.lock().unwrap().is_empty());

    l.setting.set_enabled(true).unwrap();
    l.tracking.append_from(PAGE, &webview_record());
    assert_eq!(record_count(&logs), 1);
}

#[test]
fn tracking_stays_off_after_a_restart() {
    let logs = TempDir::new("ft-logs");
    let data = TempDir::new("ft-data");
    launch(&logs, &data, 1, None).setting.set_enabled(false).unwrap();
    let l = launch(&logs, &data, 2, None);
    assert!(!l.setting.enabled());
    l.tracking.append_from(PAGE, &webview_record());
    l.tracking.track("export.finished", json!({}));
    assert_eq!(record_count(&logs), 0);
}

#[test]
fn export_writes_every_run_file_to_the_chosen_path_and_removes_nothing() {
    let logs = TempDir::new("ft-logs");
    let data = TempDir::new("ft-data");
    let first = launch(&logs, &data, 1, None);
    first.tracking.track("app.opened", json!({}));
    first.tracking.close();
    let l = launch(&logs, &data, 2, None);
    let finished = l.tracking.finished().unwrap();
    assert_eq!(finished.len(), 1);
    l.tracking.mark_sent(&finished[0]).unwrap();
    l.tracking.track("export.finished", json!({ "format": "pdf" }));
    let before = snapshot(logs.path());

    let chosen = TempDir::new("ft-chosen");
    let target = chosen.path().join("usage.zip");
    write_export(&l.tracking, &target).unwrap();

    let entries = read_zip(&fs::read(&target).unwrap());
    let current = l.tracking.current_file().file_name().unwrap().to_string_lossy().into_owned();
    let mut names: Vec<String> = entries.iter().map(|(n, _)| n.clone()).collect();
    names.sort();
    let mut expected = vec![current, format!("sent/{}", finished[0].id)];
    expected.sort();
    assert_eq!(names, expected);
    for (name, data) in &entries {
        assert_eq!(String::from_utf8(data.clone()).unwrap(), before[name]);
    }
    assert_eq!(snapshot(logs.path()), before, "exporting removes and changes nothing");
    assert_eq!(fs::read_dir(chosen.path()).unwrap().count(), 1, "no temporary file left");
}

#[test]
fn export_refuses_a_path_that_is_not_absolute() {
    let logs = TempDir::new("ft-logs");
    let data = TempDir::new("ft-data");
    let l = launch(&logs, &data, 1, None);
    assert!(write_export(&l.tracking, std::path::Path::new("usage.zip")).is_err());
}

#[test]
fn reveal_targets_the_log_folder_before_anything_is_written() {
    let parent = TempDir::new("ft-parent");
    let data = TempDir::new("ft-data");
    let folder = parent.path().join("logs");
    let logs = TempDir(folder.clone());
    let l = launch(&logs, &data, 1, None);
    assert_eq!(reveal_target(&l.tracking).unwrap(), folder);
    assert!(folder.is_dir(), "the log folder is made so there is something to show");
}

#[test]
fn reveal_targets_the_run_file_being_written() {
    let logs = TempDir::new("ft-logs");
    let data = TempDir::new("ft-data");
    let l = launch(&logs, &data, 1, None);
    l.tracking.track("app.opened", json!({}));
    assert_eq!(reveal_target(&l.tracking).unwrap(), l.tracking.current_file());
}

#[test]
fn the_export_is_named_by_the_utc_date() {
    assert_eq!(export_file_name(STARTED), "usage-data-2026-12-18.zip");
}
