// feature-tracking template: tauri-rust/setting.rs v2
//! The persisted tracking setting, the off switch a person controls, the counterpart of
//! `electron/setting.ts`. It is kept in `<app_data_dir>/feature-tracking/settings.json` as
//! `{"enabled":false}` or `{"enabled":true}`.
//!
//! - Tracking is on by default. A missing, unreadable or corrupt file, or one that does not hold
//!   a boolean `enabled`, means on.
//! - Links are never followed: a setting file or folder that is a symbolic link or junction is
//!   not read (so it means on), even one swapped in between the check and the read, and a save
//!   through a setting folder that is a link is refused.
//! - A save writes a new file beside the old one and renames it over the old, so a crash never
//!   leaves a half-written setting. Saves are serialised by a lock.
//! - The file is read once, by `open`. `enabled()` answers from memory, so it is cheap enough to
//!   check on every record.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use serde_json::Value;

use super::clock::now_ms;

pub const SETTING_FILE: &str = "settings.json";

pub struct TrackingSetting {
    folder: PathBuf,
    enabled: AtomicBool,
    saving: Mutex<()>,
}

fn is_real_folder(path: &Path) -> bool {
    fs::symlink_metadata(path).map(|m| !m.file_type().is_symlink() && m.is_dir()).unwrap_or(false)
}

/// Opens `file` for reading without following a link swapped in after it was checked, the
/// counterpart of `O_NOFOLLOW` in `electron/setting.ts`. On Windows the open does not follow a
/// reparse point, and the opened handle must be a plain file. Elsewhere the opened file must be
/// the very file `checked` described (same device and inode), so a link to another file fails.
fn open_no_follow(file: &Path, checked: &fs::Metadata) -> Option<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        std::os::windows::fs::OpenOptionsExt::custom_flags(&mut options, FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let opened = options.open(file).ok()?;
    let meta = opened.metadata().ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.dev() != checked.dev() || meta.ino() != checked.ino() {
            return None;
        }
    }
    #[cfg(not(unix))]
    let _ = checked;
    Some(opened)
}

/// The saved choice in `folder`, or true when there is none that can be read safely.
fn read_enabled(folder: &Path) -> bool {
    if !is_real_folder(folder) {
        return true;
    }
    let file = folder.join(SETTING_FILE);
    let checked = match fs::symlink_metadata(&file) {
        Ok(meta) if !meta.file_type().is_symlink() && meta.is_file() => meta,
        _ => return true,
    };
    let Some(mut opened) = open_no_follow(&file, &checked) else { return true };
    let mut text = String::new();
    if opened.read_to_string(&mut text).is_err() {
        return true;
    }
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => map.get("enabled").and_then(Value::as_bool).unwrap_or(true),
        _ => true,
    }
}

fn io_error(path: &Path, e: std::io::Error) -> String {
    format!("feature-tracking: {}: {e}", path.display())
}

/// A temporary file name beside the setting file that no other save in this process uses.
fn temp_name() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let ms = now_ms();
    format!(".{SETTING_FILE}.{}-{ms}-{}.tmp", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst))
}

fn write_enabled(folder: &Path, on: bool) -> Result<(), String> {
    if fs::symlink_metadata(folder).is_err() {
        fs::create_dir_all(folder).map_err(|e| io_error(folder, e))?;
    }
    if !is_real_folder(folder) {
        return Err(format!("feature-tracking: {} is a link or not a folder; refusing to save the setting there", folder.display()));
    }
    let temp = folder.join(temp_name());
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let written = options.open(&temp).and_then(|mut file| {
        file.write_all(format!("{}\n", serde_json::json!({ "enabled": on })).as_bytes())?;
        file.sync_all()
    });
    let result = written.and_then(|()| fs::rename(&temp, folder.join(SETTING_FILE)));
    if let Err(e) = result {
        let _ = fs::remove_file(&temp);
        return Err(io_error(&folder.join(SETTING_FILE), e));
    }
    Ok(())
}

impl TrackingSetting {
    /// Opens the setting kept in `<data_dir>/feature-tracking`. Never fails: an unreadable
    /// setting means on.
    pub fn open(data_dir: &Path) -> TrackingSetting {
        let folder = data_dir.join("feature-tracking");
        let enabled = AtomicBool::new(read_enabled(&folder));
        TrackingSetting { folder, enabled, saving: Mutex::new(()) }
    }

    /// Whether tracking is on.
    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::SeqCst)
    }

    /// Turns tracking on or off and saves the choice. The choice holds for this run even when
    /// saving fails; the error says why it was not saved.
    pub fn set_enabled(&self, on: bool) -> Result<(), String> {
        let _saving = self.saving.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        self.enabled.store(on, Ordering::SeqCst);
        write_enabled(&self.folder, on)
    }
}
