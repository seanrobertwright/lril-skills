//! The Tauri template modules that need no Tauri, compiled from the templates folder as they are
//! copied into an app. They sit side by side here as they do in the app's `feature_tracking`
//! module, so their `super::` paths resolve the same way.

#[path = "../../../templates/tauri-rust/clock.rs"]
pub mod clock;
#[path = "../../../templates/tauri-rust/controls.rs"]
pub mod controls;
#[path = "../../../templates/tauri-rust/record.rs"]
pub mod record;
#[path = "../../../templates/tauri-rust/session.rs"]
pub mod session;
#[path = "../../../templates/tauri-rust/setting.rs"]
pub mod setting;
#[path = "../../../templates/tauri-rust/tracking.rs"]
pub mod tracking;
#[path = "../../../templates/tauri-rust/trust.rs"]
pub mod trust;
#[path = "../../../templates/tauri-rust/writer.rs"]
pub mod writer;
#[path = "../../../templates/tauri-rust/zip.rs"]
pub mod zip;
