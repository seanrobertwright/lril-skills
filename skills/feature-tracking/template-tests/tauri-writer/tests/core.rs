//! The Rust side's date helper, record parsing (the same checks and `RECORD_LIMITS` as
//! `parseRecord` in `core/track.ts`), install ids, and the origin check.

mod support;

use std::fs;

use feature_tracking_tauri_writer_tests::clock::{utc_date, utc_timestamp};
use feature_tracking_tauri_writer_tests::record::{is_event_name, parse_record, RECORD_LIMITS};
use feature_tracking_tauri_writer_tests::session::{is_uuid, start_session};
use feature_tracking_tauri_writer_tests::trust::TrustedOrigins;
use serde_json::{json, Value};
use support::*;

// --- clock -------------------------------------------------------------------------------------

#[test]
fn formats_epoch_milliseconds_as_iso_8601_utc() {
    assert_eq!(utc_timestamp(0), "1970-01-01T00:00:00.000Z");
    assert_eq!(utc_timestamp(STARTED), "2026-12-18T09:30:00.000Z");
    assert_eq!(utc_timestamp(1_797_602_602_418), "2026-12-18T14:03:22.418Z");
    assert_eq!(utc_timestamp(951_782_400_000), "2000-02-29T00:00:00.000Z");
    assert_eq!(utc_timestamp(-1), "1969-12-31T23:59:59.999Z");
}

#[test]
fn gives_the_utc_date() {
    assert_eq!(utc_date(STARTED), "2026-12-18");
    assert_eq!(utc_date(1_797_638_399_999), "2026-12-18");
    assert_eq!(utc_date(1_797_638_400_000), "2026-12-19");
}

// --- parse_record ------------------------------------------------------------------------------

fn valid() -> Value {
    json!({
        "v": 1, "ts": "2026-12-18T09:30:00.000Z", "seq": 1, "name": "export.finished",
        "props": { "format": "pdf", "ms": 412, "ok": true },
        "install": INSTALL, "run": RUN_A, "app": "0.4.0", "os": "windows 11", "runtime": "tauri", "dev": false
    })
}

fn with(key: &str, value: Value) -> Value {
    let mut v = valid();
    v[key] = value;
    v
}

fn refused(value: Value, problem: &str) {
    let error = parse_record(&value).err().unwrap_or_else(|| panic!("accepted {value}"));
    assert!(error.contains("not a v1 record"), "{error}");
    assert!(error.contains(problem), "{error} should mention {problem}");
}

#[test]
fn parses_a_v1_record_and_keeps_undeclared_events() {
    let record = parse_record(&valid()).unwrap();
    assert_eq!(record.name, "export.finished");
    assert_eq!(record.props["ms"], json!(412));
    let undeclared = parse_record(&with("name", json!("nobody.declared-this"))).unwrap();
    assert_eq!(undeclared.name, "nobody.declared-this");
    let with_user = parse_record(&with("user", json!("sam"))).unwrap();
    assert_eq!(with_user.user.as_deref(), Some("sam"));
}

#[test]
fn refuses_what_is_not_a_v1_record() {
    refused(json!(null), "not an object");
    refused(json!([1]), "not an object");
    refused(with("extra", json!(1)), "unexpected field extra");
    refused(with("v", json!(2)), "v is not 1");
    refused(with("ts", json!("2026-12-18 09:30")), "ts is not");
    refused(with("seq", json!(0)), "seq is not a positive integer");
    refused(with("seq", json!(1.5)), "seq is not a positive integer");
    refused(with("name", json!("nodot")), "name is not");
    refused(with("name", json!("a b.c")), "name is not");
    refused(with("props", json!([])), "props is not an object");
    refused(with("props", json!({ "nested": { "x": 1 } })), "prop nested is not flat");
    refused(with("props", json!({ "none": null })), "prop none is not flat");
    refused(with("install", json!("")), "install is not a non-empty string");
    refused(with("os", json!(3)), "os is not a non-empty string");
    refused(with("runtime", json!("flutter")), "runtime is not");
    refused(with("dev", json!("no")), "dev is not a boolean");
    refused(with("user", json!("")), "user is not a non-empty string");
    let mut missing = valid();
    missing.as_object_mut().unwrap().remove("app");
    refused(missing, "app is not a non-empty string");
}

/// The whitespace refused in a name. `template-tests/limits.test.mjs` pins the plan check and the
/// TypeScript writer to the same list, so all three agree.
const WRITER_WHITESPACE: [u32; 26] = [
    0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
    0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];

#[test]
fn refuses_exactly_the_shared_whitespace_list_in_a_name() {
    for code in 0..=0xffffu32 {
        let Some(c) = char::from_u32(code) else { continue };
        if c == '.' {
            continue;
        }
        let expected = !WRITER_WHITESPACE.contains(&code);
        assert_eq!(is_event_name(&format!("a{c}b.used")), expected, "U+{code:04X} in the feature");
        assert_eq!(is_event_name(&format!("feature.a{c}b")), expected, "U+{code:04X} in the event");
    }
}

#[test]
fn enforces_the_record_limits_counted_in_utf16_code_units() {
    let long = |n: usize| "x".repeat(n);
    assert!(parse_record(&with("name", json!(format!("a.{}", long(RECORD_LIMITS.name_length - 2))))).is_ok());
    refused(with("name", json!(format!("a.{}", long(RECORD_LIMITS.name_length - 1)))), "name is longer than 200");

    let many: serde_json::Map<String, Value> = (0..=RECORD_LIMITS.props_keys).map(|i| (format!("k{i}"), json!(1))).collect();
    refused(with("props", Value::Object(many)), "props has more than 32 keys");
    refused(with("props", json!({ long(RECORD_LIMITS.prop_key_length + 1): 1 })), "a prop key is longer than 64");
    refused(with("props", json!({ "s": long(RECORD_LIMITS.string_prop_length + 1) })), "prop s is longer than 256");
    refused(with("user", json!(long(RECORD_LIMITS.user_length + 1))), "user is longer than 128");

    // One astral character is two UTF-16 code units, as JavaScript's `length` counts it.
    let astral = "\u{1F600}".repeat(RECORD_LIMITS.string_prop_length / 2);
    assert!(parse_record(&with("props", json!({ "s": astral }))).is_ok());
    refused(with("props", json!({ "s": format!("{astral}x") })), "prop s is longer than 256");
}

// --- install and run ids -----------------------------------------------------------------------

fn ids() -> impl FnMut() -> String {
    let mut n = 0;
    move || {
        n += 1;
        format!("00000000-0000-4000-8000-{n:012}")
    }
}

#[test]
fn makes_and_keeps_the_install_id_and_a_new_run_id_each_launch() {
    let dir = TempDir::new("ft-rust-session");
    let store = dir.path().join("feature-tracking").join("install-id");
    let first = start_session(&store, &mut ids()).unwrap();
    assert!(is_uuid(&first.install) && is_uuid(&first.run));
    assert_ne!(first.install, first.run);
    assert_eq!(fs::read_to_string(&store).unwrap(), format!("{}\n", first.install));

    let mut later = || "99999999-9999-4999-8999-999999999999".to_string();
    let second = start_session(&store, &mut later).unwrap();
    assert_eq!(second.install, first.install);
    assert_eq!(second.run, "99999999-9999-4999-8999-999999999999");
}

#[test]
fn replaces_a_stored_install_id_that_is_not_a_uuid() {
    let dir = TempDir::new("ft-rust-session");
    let store = dir.path().join("install-id");
    fs::write(&store, "../not-an-id\n").unwrap();
    let ids = start_session(&store, &mut ids()).unwrap();
    assert!(is_uuid(&ids.install));
    assert_eq!(fs::read_to_string(&store).unwrap().trim(), ids.install);
}

#[test]
fn refuses_a_random_id_that_is_not_a_uuid() {
    let dir = TempDir::new("ft-rust-session");
    let store = dir.path().join("install-id");
    let mut bad = || "nope".to_string();
    assert!(start_session(&store, &mut bad).unwrap_err().contains("not a UUID"));
}

// --- trusted origins ---------------------------------------------------------------------------

#[test]
fn trusts_only_exact_origins() {
    let trusted = TrustedOrigins::new(&["tauri://localhost", "http://tauri.localhost", "http://localhost:1420"]).unwrap();
    assert!(trusted.is_trusted("tauri://localhost/index.html"));
    assert!(trusted.is_trusted("http://tauri.localhost/"));
    assert!(trusted.is_trusted("HTTP://Tauri.Localhost:80/settings?x=1#y"));
    assert!(trusted.is_trusted("http://localhost:1420/"));
    for url in [
        "https://tauri.localhost/",
        "http://localhost:1421/",
        "http://tauri.localhost.evil.com/",
        "http://evil.com/tauri.localhost",
        "http://tauri.localhost@evil.com/",
        "file:///C:/app/index.html",
        "about:blank",
        "data:text/html,x",
        "",
        "tauri.localhost",
    ] {
        assert!(!trusted.is_trusted(url), "{url} trusted");
    }
}

#[test]
fn refuses_a_trusted_origin_that_is_not_a_bare_origin() {
    assert!(TrustedOrigins::new::<&str>(&[]).is_err());
    for origin in [
        "http://localhost:5173/admin",
        "http://localhost:5173?x",
        "http://localhost:5173#x",
        "http://user@localhost:5173",
        "file:///app",
        "localhost:5173",
        "http://",
        "http://localhost:99999",
    ] {
        assert!(TrustedOrigins::new(&[origin]).is_err(), "{origin} accepted");
    }
}
