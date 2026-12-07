//! Shared serde types.
//!
//! These are the objects exchanged between the backend and the `ui/` scripts:
//! `AppConfig`, `BroadcastStatus`, `ParsedPost`, `PipStatePayload`,
//! `PlatformCapabilities`, `UpdateCheckResult`, `UpdateProgressPayload`,
//! `RemoteManifest` and `SwoopEventPayload`.

use serde::{Deserialize, Serialize};

/// Persisted user settings (`~/.config/com.wallstreetcoder.activefrequency/settings.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppConfig {
    /// Whether the main widget stays above other windows.
    pub always_on_top: bool,
    pub pip_always_on_top: bool,
    pub magnetic_dock: bool,
    pub fade_when_idle: bool,
    pub notify_on_live: bool,
    pub notify_on_prelive: bool,
    pub notify_on_schedule: bool,
    pub auto_launch_on_live_post: bool,
    pub last_auto_launch_key: String,
    pub poll_interval_secs: u64,
    pub pos_x: Option<i32>,
    pub pos_y: Option<i32>,
    pub pip_x: Option<i32>,
    pub pip_y: Option<i32>,
    pub pip_width: u32,
    pub pip_height: u32,
    pub last_notified_key: String,
    pub autostart_initialized: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            always_on_top: true,
            pip_always_on_top: true,
            magnetic_dock: true,
            fade_when_idle: false,
            notify_on_live: true,
            notify_on_prelive: true,
            notify_on_schedule: false,
            auto_launch_on_live_post: true,
            last_auto_launch_key: String::new(),
            poll_interval_secs: 60,
            pos_x: None,
            pos_y: None,
            pip_x: None,
            pip_y: None,
            pip_width: 364,
            pip_height: 236,
            last_notified_key: String::new(),
            autostart_initialized: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ParsedPost {
    pub source: String,
    pub author: String,
    pub text: String,
    pub url: Option<String>,
    pub timestamp_utc: Option<String>,
    pub parsed_time_utc: Option<String>,
    pub parsed_time_label: Option<String>,
    pub is_today_broadcast: bool,
    pub signal: Option<String>,
}

impl Default for ParsedPost {
    fn default() -> Self {
        Self {
            source: "telegram".into(),
            author: String::new(),
            text: String::new(),
            url: None,
            timestamp_utc: None,
            parsed_time_utc: None,
            parsed_time_label: None,
            is_today_broadcast: false,
            signal: None,
        }
    }
}

/// The status payload emitted on the `status-update` event.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct BroadcastStatus {
    pub show_verdict: String,
    pub show_tonight_label: String,
    pub verdict_reason: String,
    pub subline: String,
    pub scheduled_utc: Option<String>,
    pub scheduled_label: Option<String>,
    pub stream_title: Option<String>,
    pub hls_url: Option<String>,
    pub thumb_url: Option<String>,
    pub watching_now: Option<u64>,
    pub is_live_stream: bool,
    pub stream_uploaded_utc: Option<String>,
    pub stream_age_label: Option<String>,
    pub is_replay: bool,
    pub latest_posts: Vec<ParsedPost>,
    pub checked_at_utc: String,
    pub rumble_ok: bool,
    pub telegram_ok: bool,
    pub signal_source: Option<String>,
    pub wapawapa_url: Option<String>,
    pub live_announcement_key: Option<String>,
    pub live_announcement_source: Option<String>,
    pub live_announcement_author: Option<String>,
    pub live_announcement_text: Option<String>,
    pub live_announcement_url: Option<String>,
    pub live_announcement_timestamp_utc: Option<String>,
    pub live_announcement_age_secs: Option<u64>,
    /// Present in the payload list alongside the live-stream fields.
    pub embed_url: Option<String>,
    pub stream_url: Option<String>,
    pub state: Option<String>,
}

impl Default for BroadcastStatus {
    fn default() -> Self {
        Self {
            show_verdict: "unconfirmed".into(),
            show_tonight_label: "TONIGHT: UNCONFIRMED".into(),
            verdict_reason: String::new(),
            subline: "Checking sources…".into(),
            scheduled_utc: None,
            scheduled_label: None,
            stream_title: None,
            hls_url: None,
            thumb_url: None,
            watching_now: None,
            is_live_stream: false,
            stream_uploaded_utc: None,
            stream_age_label: None,
            is_replay: false,
            latest_posts: Vec::new(),
            checked_at_utc: String::new(),
            rumble_ok: false,
            telegram_ok: false,
            signal_source: None,
            wapawapa_url: Some("https://x.com/wapawapa".into()),
            live_announcement_key: None,
            live_announcement_source: None,
            live_announcement_author: None,
            live_announcement_text: None,
            live_announcement_url: None,
            live_announcement_timestamp_utc: None,
            live_announcement_age_secs: None,
            embed_url: None,
            stream_url: None,
            state: None,
        }
    }
}

/// Emitted on `pip-state` and returned by most player commands.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PipStatePayload {
    pub open: bool,
    pub mode: String,        // "docked" | "detached" | "hidden"
    pub docked_side: String, // "above" | "below" | "none"
    pub mag_docked: bool,
    pub embed_url: Option<String>,
    pub stream_url: Option<String>,
    pub title: Option<String>,
    pub is_replay: bool,
    pub age_label: Option<String>,
    pub muted: bool,
    pub always_on_top: bool,
    pub verdict: String,
    pub player_size: String, // "normal" | "medium" | "large"
    pub micro: bool,
}

impl Default for PipStatePayload {
    fn default() -> Self {
        Self {
            open: false,
            mode: "hidden".into(),
            docked_side: "none".into(),
            mag_docked: false,
            embed_url: None,
            stream_url: None,
            title: None,
            is_replay: false,
            age_label: None,
            muted: false,
            always_on_top: true,
            verdict: "unconfirmed".into(),
            player_size: "normal".into(),
            micro: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlatformCapabilities {
    pub os: String,
    pub is_wayland: bool,
    pub supports_custom_drag: bool,
    pub supports_magnetic_dock: bool,
    pub supports_always_on_top: bool,
    pub is_appimage: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateCheckResult {
    pub has_update: bool,
    pub current_version: String,
    pub latest_version: String,
    pub download_url: Option<String>,
    pub notes: Option<String>,
}

impl Default for UpdateCheckResult {
    fn default() -> Self {
        Self {
            has_update: false,
            current_version: env!("CARGO_PKG_VERSION").into(),
            latest_version: env!("CARGO_PKG_VERSION").into(),
            download_url: None,
            notes: None,
        }
    }
}

/// Payload for the `update-progress` event.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateProgressPayload {
    pub phase: String, // downloading | verifying | installing | error | done
    pub message: String,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
}

/// Shape of `https://active-frequency.pages.dev/latest.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteManifest {
    pub version: String,
    #[serde(rename = "releasedAt", default)]
    pub released_at: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub parts_win: Option<String>,
    #[serde(rename = "sha256_win", default)]
    pub sha256_win: Option<String>,
    #[serde(rename = "sizeBytesWin", default)]
    pub size_bytes_win: Option<u64>,
    #[serde(default)]
    pub parts_linux_x64: Vec<String>,
    #[serde(rename = "sha256_linux_x64", default)]
    pub sha256_linux_x64: Option<String>,
    #[serde(rename = "sizeBytesLinuxX64", default)]
    pub size_bytes_linux_x64: Option<u64>,
    #[serde(default)]
    pub download_url: Option<String>,
    #[serde(default)]
    pub macos_dmg_url: Option<String>,
    #[serde(default)]
    pub linux_appimage_url: Option<String>,
    #[serde(default)]
    pub linux_deb_url: Option<String>,
    #[serde(default)]
    pub linux_rpm_url: Option<String>,
    #[serde(default)]
    pub notes_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwoopEventPayload {
    pub phase: String,
    pub opacity: f64,
    pub scale: f64,
    pub below: bool,
    pub above: bool,
}
