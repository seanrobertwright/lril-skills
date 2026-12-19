//! `Tracking`, the object the Tauri commands and Rust-side code share: the session, the webview's
//! `append` (sender check, record parsing, session stamping), the Rust-side `track`, and the
//! writer calls that stay on the Rust side.

mod support;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use feature_tracking_tauri_writer_tests::record::Runtime;
use feature_tracking_tauri_writer_tests::tracking::{Tracking, TrackingOptions};
use serde_json::{json, Value};
use support::*;

const APP_ORIGIN: &str = "tauri://localhost";
const PAGE: &str = "tauri://localhost/index.html";

struct Harness {
    tracking: Tracking,
    logs: TempDir,
    _data: TempDir,
    errors: Arc<Mutex<Vec<String>>>,
    enabled: Arc<AtomicBool>,
}

fn harness_with(max_bytes: Option<u64>) -> Harness {
    let logs = TempDir::new("ft-rust-logs");
    let data = TempDir::new("ft-rust-data");
    let errors = Arc::new(Mutex::new(Vec::new()));
    let enabled = Arc::new(AtomicBool::new(true));
    let mut n = 0;
    let clock = Mutex::new(STARTED);
    let sink = errors.clone();
    let switch = enabled.clone();
    let tracking = Tracking::start(TrackingOptions {
        log_dir: logs.path().to_path_buf(),
        data_dir: data.path().to_path_buf(),
        app_version: "0.6.0".to_string(),
        os: "windows 11".to_string(),
        dev: false,
        trusted_origins: vec![APP_ORIGIN.to_string()],
        enabled: Box::new(move || switch.load(Ordering::SeqCst)),
        random_id: Box::new(move || {
            n += 1;
            format!("aaaaaaaa-0000-4000-8000-{n:012}")
        }),
        now: Box::new(move || {
            let mut t = clock.lock().unwrap();
            *t += 1000;
            *t
        }),
        max_bytes,
        on_error: Box::new(move |e: &str| sink.lock().unwrap().push(e.to_string())),
    })
    .unwrap();
    Harness { tracking, logs, _data: data, errors, enabled }
}

fn harness() -> Harness {
    harness_with(None)
}

fn written(h: &Harness) -> Vec<Value> {
    snapshot(h.logs.path())
        .values()
        .flat_map(|t| lines(t).into_iter().map(|l| serde_json::from_str::<Value>(l).unwrap()).collect::<Vec<_>>())
        .collect()
}

fn webview_record(extra: Value) -> Value {
    let mut r = json!({
        "v": 1, "ts": "2026-12-18T09:31:00.000Z", "seq": 41, "name": "export.started",
        "props": { "format": "pdf" },
        "install": "ffffffff-ffff-4fff-8fff-ffffffffffff", "run": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        "app": "9.9.9", "os": "pretend os", "runtime": "web", "dev": true
    });
    for (k, v) in extra.as_object().unwrap() {
        r[k] = v.clone();
    }
    r
}

#[test]
fn starts_a_tauri_session_with_a_kept_install_id() {
    let h = harness();
    let s = h.tracking.session_for(PAGE).unwrap();
    assert_eq!(s.install, "aaaaaaaa-0000-4000-8000-000000000001");
    assert_eq!(s.run, "aaaaaaaa-0000-4000-8000-000000000002");
    assert_eq!((s.app.as_str(), s.os.as_str(), s.runtime, s.dev), ("0.6.0", "windows 11", Runtime::Tauri, false));
    assert_eq!(
        serde_json::to_value(&s).unwrap(),
        json!({ "install": s.install, "run": s.run, "app": "0.6.0", "os": "windows 11", "runtime": "tauri", "dev": false })
    );
    assert!(h.tracking.current_file().ends_with(format!("events-2026-12-18-{}.jsonl", s.run)));
}

#[test]
fn refuses_the_session_to_an_untrusted_sender() {
    let h = harness();
    for url in ["https://evil.example/", "http://tauri.localhost/", ""] {
        assert!(h.tracking.session_for(url).unwrap_err().contains("untrusted sender"));
    }
}

#[test]
fn append_keeps_only_ts_name_props_and_user_and_stamps_the_rest() {
    let h = harness();
    h.tracking.append_from(PAGE, &webview_record(json!({ "user": "sam" })));
    h.tracking.append_from(PAGE, &webview_record(json!({ "name": "nobody.declared-this", "props": {} })));
    let s = h.tracking.session_for(PAGE).unwrap();
    let records = written(&h);
    assert_eq!(records.len(), 2);
    assert_eq!(
        records[0],
        json!({
            "v": 1, "ts": "2026-12-18T09:31:00.000Z", "seq": 1, "name": "export.started", "props": { "format": "pdf" },
            "install": s.install, "run": s.run, "app": "0.6.0", "os": "windows 11", "runtime": "tauri", "dev": false, "user": "sam"
        })
    );
    assert_eq!(records[1]["name"], "nobody.declared-this");
    assert_eq!(records[1]["seq"], 2);
    assert!(h.errors.lock().unwrap().is_empty());
}

#[test]
fn append_refuses_an_untrusted_sender_and_a_bad_record_and_reports_each() {
    let h = harness();
    h.tracking.append_from("https://evil.example/", &webview_record(json!({})));
    h.tracking.append_from(PAGE, &json!({ "v": 1 }));
    h.tracking.append_from(PAGE, &webview_record(json!({ "props": { "s": "x".repeat(257) } })));
    h.tracking.append_from(PAGE, &webview_record(json!({ "sneaky": true })));
    assert!(written(&h).is_empty());
    let errors = h.errors.lock().unwrap();
    assert_eq!(errors.len(), 4, "{errors:?}");
    assert!(errors[0].contains("untrusted sender"));
    assert!(errors[1].contains("not a v1 record"));
    assert!(errors[2].contains("longer than 256"));
    assert!(errors[3].contains("unexpected field sneaky"));
}

#[test]
fn rust_side_track_writes_a_record_with_the_session_and_the_writer_seq() {
    let h = harness();
    h.tracking.append_from(PAGE, &webview_record(json!({})));
    h.tracking.track("export.finished", json!({ "format": "pdf", "ms": 412 }));
    h.tracking.track("backend.undeclared", json!({}));
    let s = h.tracking.session_for(PAGE).unwrap();
    let records = written(&h);
    assert_eq!(records.len(), 3);
    assert_eq!(
        records[1],
        json!({
            "v": 1, "ts": "2026-12-18T09:30:02.000Z", "seq": 2, "name": "export.finished", "props": { "format": "pdf", "ms": 412 },
            "install": s.install, "run": s.run, "app": "0.6.0", "os": "windows 11", "runtime": "tauri", "dev": false
        })
    );
    assert_eq!(records[2]["name"], "backend.undeclared");
    assert_eq!(records[2]["seq"], 3);
}

#[test]
fn rust_side_track_keeps_only_flat_props_and_carries_the_user_label() {
    let h = harness();
    h.tracking.set_user(Some("sam")).unwrap();
    h.tracking.track("export.finished", json!({ "ok": true, "nested": { "x": 1 }, "list": [1], "none": null }));
    h.tracking.set_user(None).unwrap();
    h.tracking.track("export.finished", Value::Null);
    let records = written(&h);
    assert_eq!(records[0]["props"], json!({ "ok": true }));
    assert_eq!(records[0]["user"], "sam");
    assert_eq!(records[1]["props"], json!({}));
    assert!(records[1].get("user").is_none());
    assert!(h.tracking.set_user(Some("")).is_err());
}

#[test]
fn rust_side_track_does_nothing_while_off() {
    let h = harness();
    h.enabled.store(false, Ordering::SeqCst);
    h.tracking.track("export.finished", json!({}));
    assert!(written(&h).is_empty());
    h.enabled.store(true, Ordering::SeqCst);
    h.tracking.track("export.finished", json!({}));
    assert_eq!(written(&h)[0]["seq"], 1);
}

#[test]
fn rust_side_track_reports_a_record_it_cannot_write_and_never_panics() {
    let h = harness();
    h.tracking.track("no-dot", json!({}));
    h.tracking.track(&format!("a.{}", "x".repeat(300)), json!({}));
    assert!(written(&h).is_empty());
    assert_eq!(h.errors.lock().unwrap().len(), 2);
}

#[test]
fn finished_mark_sent_and_export_stay_on_the_rust_side() {
    let h = harness_with(Some(1));
    h.tracking.track("export.finished", json!({}));
    h.tracking.track("export.finished", json!({}));
    let finished = h.tracking.finished().unwrap();
    assert_eq!(finished.len(), 1);
    h.tracking.mark_sent(&finished[0]).unwrap();
    let names: Vec<String> = read_zip(&h.tracking.export().unwrap()).into_iter().map(|(n, _)| n).collect();
    assert_eq!(names.len(), 2);
    assert!(names.iter().any(|n| n.starts_with("sent/")));
    h.tracking.close();
}

#[test]
fn refuses_to_start_without_a_trusted_origin() {
    let logs = TempDir::new("ft-rust-logs");
    let result = Tracking::start(TrackingOptions {
        log_dir: logs.path().to_path_buf(),
        data_dir: logs.path().to_path_buf(),
        app_version: "0.6.0".to_string(),
        os: "linux".to_string(),
        dev: true,
        trusted_origins: vec![],
        enabled: Box::new(|| true),
        random_id: Box::new(|| "aaaaaaaa-0000-4000-8000-000000000001".to_string()),
        now: Box::new(|| STARTED),
        max_bytes: None,
        on_error: Box::new(|_| {}),
    });
    assert!(result.is_err());
}

#[test]
fn can_live_in_tauri_managed_state() {
    fn managed<T: Send + Sync + 'static>() {}
    managed::<Tracking>();
}
