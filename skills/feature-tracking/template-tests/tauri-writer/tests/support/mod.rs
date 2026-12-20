//! Helpers the Rust template tests share: temporary folders, records, folder snapshots and a
//! small zip reader.
#![allow(dead_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use feature_tracking_tauri_writer_tests::record::{LogRecord, Runtime};
use serde_json::{json, Map, Value};

pub const STARTED: i64 = 1_797_586_200_000; // 2026-12-18T09:30:00.000Z
pub const RUN_A: &str = "11111111-1111-4111-8111-111111111111";
pub const RUN_B: &str = "22222222-2222-4222-8222-222222222222";
pub const INSTALL: &str = "3f2c9a1e-0000-4000-8000-000000000001";

/// A fresh, empty folder under the system temp folder, removed on drop.
pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(prefix: &str) -> TempDir {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}-{n}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn props(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => panic!("props must be an object"),
    }
}

pub fn record(seq: u64, run: &str) -> LogRecord {
    LogRecord {
        v: 1,
        ts: "2026-12-18T09:30:00.000Z".to_string(),
        seq,
        name: "export.finished".to_string(),
        props: props(json!({ "format": "pdf", "ms": seq })),
        install: INSTALL.to_string(),
        run: run.to_string(),
        app: "0.4.0".to_string(),
        os: "windows 11".to_string(),
        runtime: Runtime::Tauri,
        dev: false,
        user: None,
    }
}

pub fn line_bytes(record: &LogRecord) -> u64 {
    (serde_json::to_string(record).unwrap().len() + 1) as u64
}

/// Every file under `dir`, as `relative/path` → contents.
pub fn snapshot(dir: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, String>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(root, &path, out);
            } else {
                let rel = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                out.insert(rel, fs::read_to_string(&path).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

pub fn lines(text: &str) -> Vec<&str> {
    text.split('\n').filter(|l| !l.is_empty()).collect()
}

pub fn seqs(text: &str) -> Vec<u64> {
    lines(text)
        .iter()
        .map(|l| serde_json::from_str::<Value>(l).unwrap()["seq"].as_u64().unwrap())
        .collect()
}

fn u16_at(b: &[u8], i: usize) -> usize {
    u16::from_le_bytes([b[i], b[i + 1]]) as usize
}

fn u32_at(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            crc = if crc & 1 != 0 { 0xedb8_8320 ^ (crc >> 1) } else { crc >> 1 };
        }
    }
    !crc
}

/// Reads a zip's central directory and returns each entry's name and bytes, checking each CRC-32.
/// Stored entries only, which is all the Rust export writes.
pub fn read_zip(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let eocd = (0..=bytes.len() - 22)
        .rev()
        .find(|&i| u32_at(bytes, i) == 0x0605_4b50)
        .expect("end of central directory");
    let count = u16_at(bytes, eocd + 10);
    let mut p = u32_at(bytes, eocd + 16) as usize;
    let mut out = Vec::new();
    for _ in 0..count {
        assert_eq!(u32_at(bytes, p), 0x0201_4b50, "central directory entry");
        let method = u16_at(bytes, p + 10);
        assert_eq!(method, 0, "stored");
        let crc = u32_at(bytes, p + 16);
        let size = u32_at(bytes, p + 24) as usize;
        let name_len = u16_at(bytes, p + 28);
        let extra_len = u16_at(bytes, p + 30);
        let comment_len = u16_at(bytes, p + 32);
        let local = u32_at(bytes, p + 42) as usize;
        let name = String::from_utf8(bytes[p + 46..p + 46 + name_len].to_vec()).unwrap();
        assert_eq!(u32_at(bytes, local), 0x0403_4b50, "local header");
        let data_start = local + 30 + u16_at(bytes, local + 26) + u16_at(bytes, local + 28);
        let data = bytes[data_start..data_start + size].to_vec();
        assert_eq!(crc32(&data), crc, "crc of {name}");
        out.push((name, data));
        p += 46 + name_len + extra_len + comment_len;
    }
    out
}

/// Reports that the running test skipped what it checks, because the OS refused a link. libtest
/// has no skip, and it hides a passing test's `eprintln!` output, so this writes to the process's
/// stderr directly: `cargo test` shows a `SKIPPED` line under the test's `ok`. With
/// `FT_REQUIRE_LINKS=1` set it fails the test instead, for a machine that must run them all.
pub fn skip(reason: &str) {
    let test = std::thread::current().name().unwrap_or("a test").to_string();
    if std::env::var("FT_REQUIRE_LINKS").as_deref() == Ok("1") {
        panic!("{test}: {reason}, and FT_REQUIRE_LINKS=1 is set");
    }
    use std::io::Write;
    let _ = writeln!(std::io::stderr().lock(), "SKIPPED {test}: {reason}; nothing was checked");
}

/// Makes a file link at `link` to `target`. False when the OS refuses (such as Windows without
/// the privilege for file links), after reporting the skip, so the caller returns.
pub fn link_file(target: &Path, link: &Path) -> bool {
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(target, link);
    #[cfg(windows)]
    let made = std::os::windows::fs::symlink_file(target, link);
    match made {
        Ok(()) => true,
        Err(e) => {
            skip(&format!("the OS refused a file link ({e})"));
            false
        }
    }
}

/// Makes a folder link at `link` to `target`: a junction on Windows (which needs no privilege),
/// a symbolic link elsewhere. False when the OS refuses, after reporting the skip.
pub fn link_dir(target: &Path, link: &Path) -> bool {
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(target, link).is_ok();
    #[cfg(windows)]
    let made = std::process::Command::new("cmd")
        .arg("/C")
        .arg("mklink")
        .arg("/J")
        .arg(link)
        .arg(target)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !made {
        skip("the OS refused a folder link");
    }
    made
}
