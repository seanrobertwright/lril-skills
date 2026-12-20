// feature-tracking template: tauri-rust/writer.rs v3
//! The Tauri core's writer: the only code that writes run files. It behaves as the Electron
//! writer (`electron/writer.ts`) does.
//!
//! - Each launch writes `events-<date>-<run id>.jsonl` in the log folder (`appLogDir()`), where
//!   `<date>` is the UTC date the run started. At the size cap a new part starts:
//!   `events-<date>-<run id>.part2.jsonl`, then `.part3`, and so on. A record is never split
//!   across parts; a record larger than the cap gets a part of its own.
//! - The writer owns `seq`: it stamps every record with its own per-run count, starting at 1, and
//!   ignores the `seq` it was given, so every webview and Rust-side `track` call feeding one
//!   writer produces unique (`install`, `run`, `seq`) keys.
//! - Each record is one write of one line to a file opened in append mode, so a crash costs at
//!   most the last half-written line.
//! - `current_file()` is the part being written. Every other run file in the folder is finished.
//! - `mark_sent` moves a finished file into `sent/`. It looks the batch up by `id` among the files
//!   `finished()` lists and never uses the batch's `file` path, so it can move only a finished
//!   run file in the log folder. It never replaces a file already in `sent/`, even one that
//!   appears there while it works. Nothing is ever deleted.
//! - `export()` zips every run file, in the folder and in `sent/`, including the current one so
//!   far.
//! - Links are never followed: a symbolic link or junction named like a run file is not a run
//!   file (it is not listed, moved or exported), the current file is never written through a
//!   link, and a `sent` that is a link (or not a folder) is refused.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use super::clock::utc_date;
use super::record::LogRecord;
use super::zip::{zip, ZipEntry};

pub const SENT_FOLDER: &str = "sent";
pub const DEFAULT_MAX_BYTES: u64 = 4 * 1024 * 1024;

/// A finished run file. `id` is its name relative to the log folder; `file` is its full path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Batch {
    pub id: String,
    pub file: PathBuf,
}

pub struct RunWriterOptions {
    /// The per-user log folder, `app.path().app_log_dir()` in Tauri. Created if missing.
    pub dir: PathBuf,
    /// This launch's run id. Letters, digits, `-` and `_` only, starting with a letter or digit.
    pub run: String,
    /// When the run started, in epoch milliseconds. Its UTC date goes into the file name.
    pub started_at: i64,
    /// The size cap of one part, in bytes. Defaults to 4 MiB.
    pub max_bytes: Option<u64>,
}

pub struct RunWriter {
    dir: PathBuf,
    stem: String,
    max_bytes: u64,
    part: u32,
    file: Option<File>,
    size: u64,
    seq: u64,
}

/// Letters, digits, `-` and `_`, starting with a letter or digit.
pub fn is_run_id(run: &str) -> bool {
    let mut bytes = run.bytes();
    matches!(bytes.next(), Some(b) if b.is_ascii_alphanumeric())
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// `events-YYYY-MM-DD-<run id>.jsonl` or `events-YYYY-MM-DD-<run id>.part<N>.jsonl`.
pub fn is_run_file_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("events-") else { return false };
    let Some(rest) = rest.strip_suffix(".jsonl") else { return false };
    let b = rest.as_bytes();
    let date_ok = b.len() > 11
        && b[..11].iter().zip(b"dddd-dd-dd-").all(|(c, p)| if *p == b'd' { c.is_ascii_digit() } else { c == p });
    if !date_ok {
        return false;
    }
    let stem = &rest[11..];
    match stem.split_once('.') {
        None => is_run_id(stem),
        Some((run, part)) => {
            let digits = part.strip_prefix("part").unwrap_or("");
            is_run_id(run) && !digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit())
        }
    }
}

fn io_error(path: &Path, e: std::io::Error) -> String {
    format!("feature-tracking: {}: {e}", path.display())
}

/// The `sent/` folder of `dir`, refused when it is a link or not a folder. `create` makes it
/// when missing; otherwise a missing folder gives None.
fn sent_folder(dir: &Path, create: bool) -> Result<Option<PathBuf>, String> {
    let sent = dir.join(SENT_FOLDER);
    match fs::symlink_metadata(&sent) {
        Ok(meta) if meta.file_type().is_symlink() || !meta.is_dir() => {
            Err(format!("feature-tracking: {} is a link or not a folder; refusing to use it", sent.display()))
        }
        Ok(_) => Ok(Some(sent)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if !create {
                return Ok(None);
            }
            fs::create_dir(&sent).map_err(|e| io_error(&sent, e))?;
            Ok(Some(sent))
        }
        Err(e) => Err(io_error(&sent, e)),
    }
}

/// Moves `from` to `to` without ever replacing what is at `to`: a hard link made at `to` (which
/// fails when anything, even a dangling link, is there) and then the old name removed, or, where
/// the file system has no hard links, an exclusive copy and then the old name removed. A copy
/// that fails part-way is removed again, so it never blocks a later move or doubles an export.
/// The records are at `to` before `from` goes. `Ok(false)` means something was already at `to`
/// and nothing changed.
fn move_no_replace(from: &Path, to: &Path) -> Result<bool, String> {
    move_no_replace_with(from, to, |a, b| fs::hard_link(a, b), |source, target| std::io::copy(source, target).map(|_| ()))
}

/// `move_no_replace` with its hard-link and copy steps given as `link` and `copy`, so a test can
/// stand in for a file system without hard links, or a copy that fails part-way. Not for use
/// outside this module and its tests.
#[doc(hidden)]
pub fn move_no_replace_with(
    from: &Path,
    to: &Path,
    link: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    copy: impl FnOnce(&mut File, &mut File) -> std::io::Result<()>,
) -> Result<bool, String> {
    let taken = |e: &std::io::Error| e.kind() == std::io::ErrorKind::AlreadyExists;
    match link(from, to) {
        Ok(()) => {}
        Err(e) if taken(&e) => return Ok(false),
        Err(_) => {
            let mut source = File::open(from).map_err(|e| io_error(from, e))?;
            let mut target = match OpenOptions::new().write(true).create_new(true).open(to) {
                Ok(file) => file,
                Err(e) if taken(&e) => return Ok(false),
                Err(e) => return Err(io_error(to, e)),
            };
            // `to` is ours from here: create_new made it. Remove it if the copy does not finish.
            let copied = copy(&mut source, &mut target).and_then(|()| target.sync_all());
            if let Err(e) = copied {
                drop(target);
                let _ = fs::remove_file(to);
                return Err(io_error(to, e));
            }
        }
    }
    fs::remove_file(from).map_err(|e| io_error(from, e))?;
    Ok(true)
}

/// The run files directly in `folder`, sorted by name: regular files only, never a link. A
/// missing folder has none.
fn run_files(folder: &Path) -> Result<Vec<String>, String> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(io_error(folder, e)),
    };
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| io_error(folder, e))?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        // `DirEntry::file_type` does not follow links: a link is never `is_file()`.
        if is_run_file_name(&name) && entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}

impl RunWriter {
    pub fn new(options: RunWriterOptions) -> Result<RunWriter, String> {
        if !is_run_id(&options.run) {
            return Err(format!("feature-tracking: run id must be letters, digits, - or _: {:?}", options.run));
        }
        let max_bytes = options.max_bytes.unwrap_or(DEFAULT_MAX_BYTES);
        if max_bytes == 0 {
            return Err("feature-tracking: max_bytes must be a positive integer: 0".into());
        }
        Ok(RunWriter {
            dir: options.dir,
            stem: format!("events-{}-{}", utc_date(options.started_at), options.run),
            max_bytes,
            part: 1,
            file: None,
            size: 0,
            seq: 0,
        })
    }

    fn file_name(&self) -> String {
        if self.part == 1 {
            format!("{}.jsonl", self.stem)
        } else {
            format!("{}.part{}.jsonl", self.stem, self.part)
        }
    }

    /// The full path of the part being written. It may not exist until the first record.
    pub fn current_file(&self) -> PathBuf {
        self.dir.join(self.file_name())
    }

    fn open(&mut self) -> Result<(), String> {
        if self.file.is_none() {
            fs::create_dir_all(&self.dir).map_err(|e| io_error(&self.dir, e))?;
            let path = self.current_file();
            if fs::symlink_metadata(&path).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
                return Err(format!("feature-tracking: {} is a link; refusing to write through it", path.display()));
            }
            let file = OpenOptions::new().create(true).append(true).open(&path).map_err(|e| io_error(&path, e))?;
            self.size = file.metadata().map_err(|e| io_error(&path, e))?.len();
            self.file = Some(file);
        }
        Ok(())
    }

    /// Closes the open part. A later `append` reopens it.
    pub fn close(&mut self) {
        self.file = None;
    }

    /// Writes `record` as one line, stamped with this writer's next `seq`.
    pub fn append(&mut self, record: &LogRecord) -> Result<(), String> {
        let stamped = LogRecord { seq: self.seq + 1, ..record.clone() };
        let mut line = serde_json::to_vec(&stamped).map_err(|e| format!("feature-tracking: {e}"))?;
        line.push(b'\n');
        let length = line.len() as u64;
        self.open()?;
        if self.size > 0 && self.size + length > self.max_bytes {
            self.close();
            self.part += 1;
            self.open()?;
        }
        let path = self.current_file();
        let file = self.file.as_mut().expect("opened above");
        file.write_all(&line).map_err(|e| io_error(&path, e))?;
        self.seq += 1;
        self.size += length;
        Ok(())
    }

    /// Every run file in the log folder except the one being written, sorted by name.
    pub fn finished(&self) -> Result<Vec<Batch>, String> {
        let current = self.file_name();
        Ok(run_files(&self.dir)?
            .into_iter()
            .filter(|name| *name != current)
            .map(|name| Batch { file: self.dir.join(&name), id: name })
            .collect())
    }

    /// Moves the finished run file named `batch.id` into `sent/`. `batch.file` is never used.
    pub fn mark_sent(&self, batch: &Batch) -> Result<(), String> {
        let found = self.finished()?.into_iter().find(|b| b.id == batch.id);
        let Some(found) = found else {
            return Err(format!("feature-tracking: not a finished run file: {:?}", batch.id));
        };
        let sent = sent_folder(&self.dir, true)?.expect("created when missing");
        let target = sent.join(&found.id);
        if fs::symlink_metadata(&target).is_ok() || !move_no_replace(&found.file, &target)? {
            return Err(format!("feature-tracking: {} is already in sent/", found.id));
        }
        Ok(())
    }

    /// A zip of every run file, in the log folder and in `sent/`, including the current one.
    pub fn export(&self) -> Result<Vec<u8>, String> {
        let mut entries = Vec::new();
        for name in run_files(&self.dir)? {
            let path = self.dir.join(&name);
            entries.push(ZipEntry { data: fs::read(&path).map_err(|e| io_error(&path, e))?, name });
        }
        let sent = match sent_folder(&self.dir, false)? {
            Some(sent) => sent,
            None => return zip(&entries),
        };
        for name in run_files(&sent)? {
            let path = sent.join(&name);
            entries.push(ZipEntry { data: fs::read(&path).map_err(|e| io_error(&path, e))?, name: format!("{SENT_FOLDER}/{name}") });
        }
        zip(&entries)
    }
}
