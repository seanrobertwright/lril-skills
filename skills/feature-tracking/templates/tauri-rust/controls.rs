// feature-tracking template: tauri-rust/controls.rs v1
//! What the "Export usage data" and "Reveal usage data" menu items do, kept free of Tauri so it is
//! tested without it. `menu.rs` builds the menu, asks the save dialog for a path and calls these.
//!
//! - `write_export` writes the `Tracking`'s export zip (every run file, in the log folder and in
//!   `sent/`, including the current one so far) to the path the save dialog gave. It is a copy:
//!   nothing in the log folder is moved or removed.
//! - `reveal_target` is what Reveal shows: the run file being written, so the file manager opens
//!   the log folder with it selected, or, before anything is written, the log folder itself.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::clock::utc_date;
use super::tracking::Tracking;

/// The file name the save dialog suggests: `usage-data-<UTC date>.zip`.
pub fn export_file_name(now_ms: i64) -> String {
    format!("usage-data-{}.zip", utc_date(now_ms))
}

fn io_error(path: &Path, e: std::io::Error) -> String {
    format!("feature-tracking: {}: {e}", path.display())
}

/// Writes the export zip to `to`, an absolute path from the save dialog. The zip is written beside
/// `to` and renamed over it, so a half-written zip never lands there.
pub fn write_export(tracking: &Tracking, to: &Path) -> Result<(), String> {
    if !to.is_absolute() {
        return Err(format!("feature-tracking: the save dialog gave a path that is not absolute: {}", to.display()));
    }
    let (Some(folder), Some(name)) = (to.parent(), to.file_name()) else {
        return Err(format!("feature-tracking: not a file path: {}", to.display()));
    };
    let bytes = tracking.export()?;
    fs::create_dir_all(folder).map_err(|e| io_error(folder, e))?;
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let temp = folder.join(format!(
        ".{}.{}-{}.tmp",
        name.to_string_lossy(),
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::SeqCst)
    ));
    let result = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .and_then(|mut file| {
            file.write_all(&bytes)?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&temp, to));
    if let Err(e) = result {
        let _ = fs::remove_file(&temp);
        return Err(io_error(to, e));
    }
    Ok(())
}

/// What Reveal shows: the run file being written when it exists, otherwise the log folder, made
/// if missing so there is something to show.
pub fn reveal_target(tracking: &Tracking) -> Result<PathBuf, String> {
    let current = tracking.current_file();
    if fs::symlink_metadata(&current).map(|m| m.is_file()).unwrap_or(false) {
        return Ok(current);
    }
    let folder = current.parent().map(Path::to_path_buf).ok_or_else(|| "feature-tracking: the run file has no folder".to_string())?;
    fs::create_dir_all(&folder).map_err(|e| io_error(&folder, e))?;
    Ok(folder)
}
