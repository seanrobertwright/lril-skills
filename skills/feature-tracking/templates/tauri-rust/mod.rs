// feature-tracking template: tauri-rust/mod.rs v2
//! The Rust side of feature tracking for a Tauri v2 app. Setup copies this folder to
//! `src-tauri/src/feature_tracking/`; declare it with `mod feature_tracking;` in `lib.rs` (or
//! `main.rs`). See the templates README for the wiring and the Cargo dependencies.

pub mod clock;
pub mod commands;
pub mod controls;
pub mod menu;
pub mod record;
pub mod session;
pub mod setting;
pub mod tracking;
pub mod trust;
pub mod writer;
pub mod zip;

// The commands are not re-exported here: `tauri::generate_handler!` needs their full paths,
// `feature_tracking::commands::feature_tracking_session` and `..._append`.
pub use commands::{setup_tracking, SetupOptions};
pub use menu::usage_data_menu;
pub use setting::TrackingSetting;
pub use tracking::Tracking;
