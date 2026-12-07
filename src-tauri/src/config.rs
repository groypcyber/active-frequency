//! Settings persistence.
//!
//! Settings live at the Tauri app-config directory under the bundle identifier
//! `com.wallstreetcoder.activefrequency`, e.g.
//! `~/.config/com.wallstreetcoder.activefrequency/settings.json` on Linux,
//! `%APPDATA%\com.wallstreetcoder.activefrequency\settings.json` on Windows and
//! `~/Library/Application Support/com.wallstreetcoder.activefrequency/settings.json`
//! on macOS.

use crate::model::AppConfig;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub fn config_path(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    dir.join("settings.json")
}

pub fn load(app: &AppHandle) -> AppConfig {
    let path = config_path(app);
    match std::fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => AppConfig::default(),
    }
}

pub fn save(app: &AppHandle, cfg: &AppConfig) -> Result<(), String> {
    let path = config_path(app);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let raw = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(&path, raw).map_err(|e| e.to_string())
}
