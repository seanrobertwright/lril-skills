// feature-tracking template: tauri-rust/record.rs v1
//! The v1 record on the Rust side: its fields in the order they are written, and
//! `parse_record`, the same checks and `RECORD_LIMITS` as `parseRecord` in `core/track.ts`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The record format version. Bumped only on a breaking change, never for a new optional field.
pub const RECORD_VERSION: u64 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Runtime {
    Tauri,
    Electron,
    Web,
}

/// One v1 record: one flat JSON object per line of a run file, its fields written in this order.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LogRecord {
    pub v: u64,
    pub ts: String,
    pub seq: u64,
    pub name: String,
    /// Flat values only: strings, numbers and booleans.
    pub props: Map<String, Value>,
    pub install: String,
    pub run: String,
    pub app: String,
    pub os: String,
    pub runtime: Runtime,
    pub dev: bool,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub user: Option<String>,
}

/// Size limits on a record, so one bad sender cannot fill the disk. Lengths count UTF-16 code
/// units, as JavaScript's `length` does, so they match `RECORD_LIMITS` in `core/track.ts`.
pub struct RecordLimits {
    /// The longest `name`, `<feature>.<event>`.
    pub name_length: usize,
    /// The most keys in `props`.
    pub props_keys: usize,
    /// The longest prop key.
    pub prop_key_length: usize,
    /// The longest string prop value.
    pub string_prop_length: usize,
    /// The longest `user` label.
    pub user_length: usize,
}

pub const RECORD_LIMITS: RecordLimits =
    RecordLimits { name_length: 200, props_keys: 32, prop_key_length: 64, string_prop_length: 256, user_length: 128 };

const FIELDS: [&str; 12] = ["v", "ts", "seq", "name", "props", "install", "run", "app", "os", "runtime", "dev", "user"];

fn js_length(s: &str) -> usize {
    s.encode_utf16().count()
}

fn is_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

/// `<feature>.<event>`: no space anywhere, no dot in the feature, a non-empty event.
pub fn is_event_name(name: &str) -> bool {
    match name.split_once('.') {
        Some((feature, event)) => {
            !feature.is_empty() && !event.is_empty() && !name.chars().any(is_space)
        }
        None => false,
    }
}

/// `YYYY-MM-DDTHH:MM:SS.mmmZ`.
fn is_timestamp(ts: &str) -> bool {
    let b = ts.as_bytes();
    const PATTERN: &[u8] = b"dddd-dd-ddTdd:dd:dd.dddZ";
    b.len() == PATTERN.len()
        && b.iter().zip(PATTERN).all(|(c, p)| if *p == b'd' { c.is_ascii_digit() } else { c == p })
}

fn is_flat(value: &Value) -> bool {
    matches!(value, Value::String(_) | Value::Number(_) | Value::Bool(_))
}

/// Only the flat string, number and boolean values of `props`, the only kinds v1 props carry.
/// Anything that is not an object gives no props.
pub fn flat_props(props: &Value) -> Map<String, Value> {
    match props {
        Value::Object(map) => map.iter().filter(|(_, v)| is_flat(v)).map(|(k, v)| (k.clone(), v.clone())).collect(),
        _ => Map::new(),
    }
}

fn non_empty_string(r: &Map<String, Value>, key: &str) -> Result<String, String> {
    match r.get(key) {
        Some(Value::String(s)) if !s.is_empty() => Ok(s.clone()),
        _ => Err(format!("{key} is not a non-empty string")),
    }
}

fn is_positive_integer(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Number(n)) => match (n.as_u64(), n.as_f64()) {
            (Some(u), _) => u >= 1,
            (None, Some(f)) => f >= 1.0 && f.fract() == 0.0,
            _ => false,
        },
        _ => false,
    }
}

/// Checks a value received from outside the Rust side (the webview's `append`) against the v1
/// record format and `RECORD_LIMITS`. Returns the record, or an error naming the first problem.
/// The event name is checked for its `<feature>.<event>` shape and length only, never against
/// the plan, so undeclared events pass.
pub fn parse_record(value: &Value) -> Result<LogRecord, String> {
    check(value).map_err(|problem| format!("feature-tracking: not a v1 record: {problem}"))
}

fn check(value: &Value) -> Result<LogRecord, String> {
    let r = value.as_object().ok_or("not an object")?;
    if let Some(key) = r.keys().find(|k| !FIELDS.contains(&k.as_str())) {
        return Err(format!("unexpected field {key}"));
    }
    if r.get("v").and_then(Value::as_u64) != Some(RECORD_VERSION) {
        return Err(format!("v is not {RECORD_VERSION}"));
    }
    let ts = match r.get("ts") {
        Some(Value::String(ts)) if is_timestamp(ts) => ts.clone(),
        _ => return Err("ts is not ISO 8601 UTC with milliseconds".into()),
    };
    if !is_positive_integer(r.get("seq")) {
        return Err("seq is not a positive integer".into());
    }
    let seq = r["seq"].as_f64().unwrap_or(1.0) as u64;
    let name = match r.get("name") {
        Some(Value::String(name)) if is_event_name(name) => name.clone(),
        _ => return Err("name is not <feature>.<event>".into()),
    };
    if js_length(&name) > RECORD_LIMITS.name_length {
        return Err(format!("name is longer than {}", RECORD_LIMITS.name_length));
    }
    let props = match r.get("props") {
        Some(Value::Object(props)) => props.clone(),
        _ => return Err("props is not an object".into()),
    };
    if props.len() > RECORD_LIMITS.props_keys {
        return Err(format!("props has more than {} keys", RECORD_LIMITS.props_keys));
    }
    for (key, prop) in &props {
        if js_length(key) > RECORD_LIMITS.prop_key_length {
            return Err(format!("a prop key is longer than {}", RECORD_LIMITS.prop_key_length));
        }
        if !is_flat(prop) {
            return Err(format!("prop {key} is not flat"));
        }
        if let Value::String(s) = prop {
            if js_length(s) > RECORD_LIMITS.string_prop_length {
                return Err(format!("prop {key} is longer than {}", RECORD_LIMITS.string_prop_length));
            }
        }
    }
    let install = non_empty_string(r, "install")?;
    let run = non_empty_string(r, "run")?;
    let app = non_empty_string(r, "app")?;
    let os = non_empty_string(r, "os")?;
    let runtime = match r.get("runtime").and_then(Value::as_str) {
        Some("tauri") => Runtime::Tauri,
        Some("electron") => Runtime::Electron,
        Some("web") => Runtime::Web,
        _ => return Err("runtime is not tauri, electron or web".into()),
    };
    let dev = r.get("dev").and_then(Value::as_bool).ok_or("dev is not a boolean")?;
    let user = match r.get("user") {
        None => None,
        Some(Value::String(u)) if !u.is_empty() => {
            if js_length(u) > RECORD_LIMITS.user_length {
                return Err(format!("user is longer than {}", RECORD_LIMITS.user_length));
            }
            Some(u.clone())
        }
        Some(_) => return Err("user is not a non-empty string".into()),
    };
    Ok(LogRecord { v: RECORD_VERSION, ts, seq, name, props, install, run, app, os, runtime, dev, user })
}
