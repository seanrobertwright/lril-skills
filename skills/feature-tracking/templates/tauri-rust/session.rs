// feature-tracking template: tauri-rust/session.rs v1
//! The run's session: the install id kept between launches and a new run id per launch, the
//! counterpart of `startSession` in `core/track.ts`.

use std::fs;
use std::path::Path;

use serde::Serialize;

use super::record::Runtime;

/// Everything a record carries that stays the same for a whole run. The webview gets it from
/// the `feature_tracking_session` command; its fields match `Session` in `core/track.ts`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Session {
    pub install: String,
    pub run: String,
    pub app: String,
    pub os: String,
    pub runtime: Runtime,
    pub dev: bool,
}

/// The two ids `start_session` returns.
#[derive(Clone, Debug, PartialEq)]
pub struct Ids {
    pub install: String,
    pub run: String,
}

/// A lowercase UUID such as `3f2c9a1e-7d4b-4e8a-9c21-5b6f0a1d2e3c`.
pub fn is_uuid(value: &str) -> bool {
    let b = value.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_digit() || (b'a'..=b'f').contains(c),
        })
}

fn new_id(random_id: &mut dyn FnMut() -> String) -> Result<String, String> {
    let id = random_id();
    if is_uuid(&id) {
        Ok(id)
    } else {
        Err(format!("feature-tracking: random_id gave {id:?}, which is not a UUID"))
    }
}

/// Call once per launch. The install id is read from the file `store`, or made and written there
/// on the first launch (or when the stored value is not a UUID). The run id is new on every call.
/// `random_id` must return a new lowercase UUID on each call.
pub fn start_session(store: &Path, random_id: &mut dyn FnMut() -> String) -> Result<Ids, String> {
    let stored = fs::read_to_string(store).ok().map(|s| s.trim().to_string());
    let install = match stored {
        Some(id) if is_uuid(&id) => id,
        _ => {
            let id = new_id(random_id)?;
            if let Some(parent) = store.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("feature-tracking: {}: {e}", parent.display()))?;
            }
            fs::write(store, format!("{id}\n")).map_err(|e| format!("feature-tracking: {}: {e}", store.display()))?;
            id
        }
    };
    Ok(Ids { install, run: new_id(random_id)? })
}
