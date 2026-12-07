//! Active Frequency — Tauri v2 backend.
//!
//! Owns application state, the status poller, window geometry, the tray menu,
//! notifications and the OTA updater. The frontend in `ui/` talks to it through
//! the commands registered in [`run`] and the events emitted by the modules
//! below.

mod config;
mod model;
mod status;
mod tray;
mod updater;
mod windows;

pub use model::*;

use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartExt};
use tauri_plugin_notification::NotificationExt;

#[derive(Default)]
pub struct DragState {
    last_cursor: Option<(f64, f64)>,
    window_pos: Option<(i32, i32)>,
}

pub struct AppState {
    pub config: Mutex<AppConfig>,
    pub status: Mutex<BroadcastStatus>,
    pub pip: Mutex<PipStatePayload>,
    pub update: Mutex<Option<UpdateCheckResult>>,
    pub drag: Mutex<DragState>,
}

impl AppState {
    fn new(config: AppConfig) -> Self {
        Self {
            config: Mutex::new(config),
            status: Mutex::new(BroadcastStatus::default()),
            pip: Mutex::new(PipStatePayload::default()),
            update: Mutex::new(None),
            drag: Mutex::new(DragState::default()),
        }
    }
}

// ---------------------------------------------------------------------------
// Status / config
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_status(state: State<AppState>) -> BroadcastStatus {
    state.status.lock().unwrap().clone()
}

#[tauri::command]
fn get_config(state: State<AppState>) -> AppConfig {
    state.config.lock().unwrap().clone()
}

#[tauri::command]
fn save_config(
    app: AppHandle,
    state: State<AppState>,
    new_config: AppConfig,
) -> Result<AppConfig, String> {
    config::save(&app, &new_config)?;
    {
        let mut cfg = state.config.lock().unwrap();
        *cfg = new_config.clone();
    }
    if let Ok(win) = windows::main_window(&app) {
        let _ = win.set_always_on_top(new_config.always_on_top);
    }
    if let Ok(win) = windows::pip_window(&app) {
        let _ = win.set_always_on_top(new_config.pip_always_on_top);
    }
    let _ = app.emit("config-update", new_config.clone());
    Ok(new_config)
}

#[tauri::command]
fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
fn get_platform_capabilities() -> PlatformCapabilities {
    let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
    let is_appimage = std::env::var_os("APPIMAGE").is_some();
    PlatformCapabilities {
        os: std::env::consts::OS.into(),
        is_wayland,
        supports_custom_drag: !is_wayland,
        supports_magnetic_dock: true,
        supports_always_on_top: true,
        is_appimage,
    }
}

#[tauri::command]
async fn refresh_now(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BroadcastStatus, String> {
    let snapshot = status::poll(&status::client()).await;
    {
        let mut st = state.status.lock().unwrap();
        *st = snapshot.clone();
    }
    let _ = app.emit("status-update", snapshot.clone());
    Ok(snapshot)
}

// ---------------------------------------------------------------------------
// Player window
// ---------------------------------------------------------------------------

#[tauri::command]
fn open_stream_docked(
    app: AppHandle,
    state: State<AppState>,
    embed_url: Option<String>,
    stream_url: Option<String>,
    title: Option<String>,
    is_replay: Option<bool>,
    age_label: Option<String>,
    muted: Option<bool>,
) -> Result<PipStatePayload, String> {
    let verdict = state.status.lock().unwrap().show_verdict.clone();
    let mut pip = state.pip.lock().unwrap();
    pip.open = true;
    pip.mode = "docked".into();
    pip.docked_side = "below".into();
    pip.embed_url = embed_url.filter(|s| !s.is_empty()).or(stream_url.clone());
    pip.stream_url = stream_url;
    pip.title = title;
    pip.is_replay = is_replay.unwrap_or(false);
    pip.age_label = age_label;
    pip.muted = muted.unwrap_or(false);
    pip.verdict = verdict;
    windows::dock_player(&app, &mut pip)?;
    Ok(pip.clone())
}

#[tauri::command]
fn hide_stream_player(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    let mut pip = state.pip.lock().unwrap();
    windows::hide_player(&app, &mut pip)
}

#[tauri::command]
fn set_player_mode(
    app: AppHandle,
    state: State<AppState>,
    mode: String,
) -> Result<PipStatePayload, String> {
    let mut pip = state.pip.lock().unwrap();
    let cfg = state.config.lock().unwrap().clone();
    match mode.as_str() {
        "docked" => windows::dock_player(&app, &mut pip)?,
        "detached" => windows::detach_player(
            &app,
            &mut pip,
            cfg.pip_x,
            cfg.pip_y,
            Some(cfg.pip_width),
            Some(cfg.pip_height),
        )?,
        _ => windows::hide_player(&app, &mut pip)?,
    }
    Ok(pip.clone())
}

#[tauri::command]
fn set_docked_player_layout(
    app: AppHandle,
    state: State<AppState>,
    player_size: String,
    micro: Option<bool>,
) -> Result<PipStatePayload, String> {
    let mut pip = state.pip.lock().unwrap();
    pip.player_size = player_size;
    pip.micro = micro.unwrap_or(false);

    if pip.mode == "docked" {
        let width = match pip.player_size.as_str() {
            "large" => 720.0,
            "medium" => 520.0,
            _ => 364.0,
        };
        if let Ok(win) = windows::main_window(&app) {
            if let Ok(size) = win.outer_size() {
                let scale = win.scale_factor().unwrap_or(1.0);
                let height = size.height as f64 / scale;
                let _ = win.set_size(tauri::LogicalSize::new(width, height));
            }
        }
        windows::dock_player(&app, &mut pip)?;
    } else {
        windows::emit_pip(&app, &pip);
    }
    Ok(pip.clone())
}

#[tauri::command]
fn sync_docked_player(
    app: AppHandle,
    state: State<AppState>,
    animate: Option<bool>,
) -> Result<PipStatePayload, String> {
    let _ = animate;
    let mut pip = state.pip.lock().unwrap();
    if pip.mode == "docked" {
        windows::dock_player(&app, &mut pip)?;
    } else {
        windows::emit_pip(&app, &pip);
    }
    Ok(pip.clone())
}

#[tauri::command]
fn close_pip(
    app: AppHandle,
    state: State<AppState>,
    dock_back: Option<bool>,
) -> Result<(), String> {
    let mut pip = state.pip.lock().unwrap();
    if dock_back.unwrap_or(false) {
        windows::dock_player(&app, &mut pip)?;
        Ok(())
    } else {
        windows::hide_player(&app, &mut pip)
    }
}

#[tauri::command]
fn get_pip_state(state: State<AppState>) -> PipStatePayload {
    state.pip.lock().unwrap().clone()
}

#[tauri::command]
fn set_pip_always_on_top(app: AppHandle, state: State<AppState>, enabled: bool) {
    if let Ok(win) = windows::pip_window(&app) {
        let _ = win.set_always_on_top(enabled);
    }
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.pip_always_on_top = enabled;
        let _ = config::save(&app, &cfg);
    }
    {
        let mut pip = state.pip.lock().unwrap();
        pip.always_on_top = enabled;
        windows::emit_pip(&app, &pip);
    }
}

#[tauri::command]
fn set_pip_webview_muted(app: AppHandle, state: State<AppState>, muted: bool) {
    let mut pip = state.pip.lock().unwrap();
    pip.muted = muted;
    windows::emit_pip(&app, &pip);
}

#[tauri::command]
fn begin_pip_physics_drag(app: AppHandle, state: State<AppState>) {
    begin_drag(&app, &state, true);
}

#[tauri::command]
fn begin_physics_drag(app: AppHandle, state: State<AppState>) {
    begin_drag(&app, &state, false);
}

fn begin_drag(app: &AppHandle, state: &State<AppState>, pip: bool) {
    let win = if pip {
        windows::pip_window(app)
    } else {
        windows::main_window(app)
    };
    if let Ok(win) = win {
        if let Ok(pos) = win.outer_position() {
            let mut d = state.drag.lock().unwrap();
            d.window_pos = Some((pos.x, pos.y));
            d.last_cursor = None;
        }
    }
}

#[tauri::command]
fn update_pip_physics_drag_cursor(
    app: AppHandle,
    state: State<AppState>,
    screen_x: f64,
    screen_y: f64,
) {
    step_drag(&app, &state, screen_x, screen_y, true);
}

#[tauri::command]
fn update_physics_drag(app: AppHandle, state: State<AppState>, screen_x: f64, screen_y: f64) {
    step_drag(&app, &state, screen_x, screen_y, false);
}

fn step_drag(app: &AppHandle, state: &State<AppState>, x: f64, y: f64, pip: bool) {
    let win = if pip {
        windows::pip_window(app)
    } else {
        windows::main_window(app)
    };
    let Ok(win) = win else { return };
    let mut d = state.drag.lock().unwrap();
    if let (Some((lx, ly)), Some((wx, wy))) = (d.last_cursor, d.window_pos) {
        let nx = wx + (x - lx) as i32;
        let ny = wy + (y - ly) as i32;
        let _ = win.set_position(tauri::PhysicalPosition::new(nx, ny));
        d.window_pos = Some((nx, ny));
    }
    d.last_cursor = Some((x, y));
}

#[tauri::command]
fn end_pip_physics_drag(app: AppHandle, state: State<AppState>) {
    end_drag(&app, &state, true);
}

#[tauri::command]
fn end_physics_drag(app: AppHandle, state: State<AppState>) {
    end_drag(&app, &state, false);
}

fn end_drag(app: &AppHandle, state: &State<AppState>, pip: bool) {
    let win = if pip {
        windows::pip_window(app)
    } else {
        windows::main_window(app)
    };
    if let Ok(win) = win {
        if let Ok(pos) = win.outer_position() {
            let mut cfg = state.config.lock().unwrap();
            if pip {
                cfg.pip_x = Some(pos.x);
                cfg.pip_y = Some(pos.y);
            } else {
                cfg.pos_x = Some(pos.x);
                cfg.pos_y = Some(pos.y);
            }
            let _ = config::save(app, &cfg);
        }
    }
    let mut d = state.drag.lock().unwrap();
    d.last_cursor = None;
    d.window_pos = None;
}

#[tauri::command]
fn finish_drag(app: AppHandle, state: State<AppState>) {
    end_drag(&app, &state, false);
    let mut pip = state.pip.lock().unwrap();
    if pip.mode == "detached" {
        let _ = windows::dock_player(&app, &mut pip);
    }
}

#[tauri::command]
fn snap_to_corner(app: AppHandle) {
    let Ok(win) = windows::main_window(&app) else {
        return;
    };
    let Ok(Some(monitor)) = win.current_monitor() else {
        return;
    };
    let pos = monitor.position();
    let size = monitor.size();
    let win_size = win
        .outer_size()
        .unwrap_or(tauri::PhysicalSize::new(364, 162));
    let target = tauri::PhysicalPosition::new(
        pos.x + size.width as i32 - win_size.width as i32 - 16,
        pos.y + 16,
    );
    let _ = win.set_position(windows::clamp_to_monitor(&app, target));
}

// ---------------------------------------------------------------------------
// Widget / settings / misc
// ---------------------------------------------------------------------------

#[tauri::command]
fn set_widget_size(
    app: AppHandle,
    width: f64,
    height: f64,
    animate: Option<bool>,
) -> Result<(), String> {
    let _ = animate;
    windows::set_main_size(&app, width, height)
}

#[tauri::command]
fn set_window_opacity(app: AppHandle, opacity: f64) {
    // The frontend also applies CSS opacity; this persists a hint for the widget.
    let _ = windows::main_window(&app).map(|w| {
        let _ = w.set_focus();
    });
    let _ = app.emit("window-opacity", opacity);
}

#[tauri::command]
fn toggle_settings_popup(app: AppHandle) -> Result<(), String> {
    windows::toggle_settings(&app).map(|_| ())
}

#[tauri::command]
fn close_settings_popup(app: AppHandle) -> Result<(), String> {
    windows::show_settings(&app, false)
}

#[tauri::command]
fn minimize_to_tray(app: AppHandle) {
    for label in ["main", "pip", "settings"] {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.hide();
        }
    }
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: AppHandle, state: State<AppState>, enabled: bool) -> Result<bool, String> {
    let manager = app.autolaunch();
    if enabled {
        manager.enable().map_err(|e| e.to_string())?;
    } else {
        manager.disable().map_err(|e| e.to_string())?;
    }
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.autostart_initialized = true;
        let _ = config::save(&app, &cfg);
    }
    Ok(enabled)
}

// ---------------------------------------------------------------------------
// Updates
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_update_status(state: State<AppState>) -> Option<UpdateCheckResult> {
    state.update.lock().unwrap().clone()
}

#[tauri::command]
async fn check_for_updates(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateCheckResult, String> {
    let result = updater::check(&app).await?;
    {
        let mut slot = state.update.lock().unwrap();
        *slot = Some(result.clone());
    }
    let _ = app.emit("update-available", result.clone());
    Ok(result)
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    updater::install(&app).await
}

// ---------------------------------------------------------------------------
// Poller
// ---------------------------------------------------------------------------

fn spawn_poller(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let client = status::client();
        tokio::time::sleep(Duration::from_secs(2)).await;

        loop {
            let (interval, auto_launch, cfg) = {
                let st = app.state::<AppState>();
                let c = st.config.lock().unwrap();
                (
                    c.poll_interval_secs.max(15),
                    c.auto_launch_on_live_post,
                    c.clone(),
                )
            };

            let snapshot = status::poll(&client).await;
            {
                let st = app.state::<AppState>();
                *st.status.lock().unwrap() = snapshot.clone();
            }
            let _ = app.emit("status-update", snapshot.clone());

            if auto_launch && snapshot.show_verdict == "live" {
                let key = snapshot
                    .live_announcement_key
                    .clone()
                    .or_else(|| snapshot.embed_url.clone())
                    .or_else(|| snapshot.stream_url.clone())
                    .unwrap_or_default();
                if !key.is_empty() && key != cfg.last_auto_launch_key {
                    let _ = app.emit("auto-launch-live", snapshot.clone());
                    let _ = app
                        .notification()
                        .builder()
                        .title("Active Frequency — LIVE NOW")
                        .body(
                            snapshot
                                .stream_title
                                .clone()
                                .unwrap_or_else(|| "Nick is live.".into()),
                        )
                        .show();
                    {
                        let st = app.state::<AppState>();
                        let mut c = st.config.lock().unwrap();
                        c.last_auto_launch_key = key;
                        let _ = config::save(&app, &c);
                    }
                }
            }

            tokio::time::sleep(Duration::from_secs(interval)).await;
        }
    });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_status,
            get_config,
            save_config,
            get_app_version,
            get_platform_capabilities,
            refresh_now,
            open_stream_docked,
            hide_stream_player,
            set_player_mode,
            set_docked_player_layout,
            sync_docked_player,
            close_pip,
            get_pip_state,
            set_pip_always_on_top,
            set_pip_webview_muted,
            begin_pip_physics_drag,
            update_pip_physics_drag_cursor,
            end_pip_physics_drag,
            begin_physics_drag,
            update_physics_drag,
            end_physics_drag,
            finish_drag,
            snap_to_corner,
            set_widget_size,
            set_window_opacity,
            toggle_settings_popup,
            close_settings_popup,
            minimize_to_tray,
            quit_app,
            open_external,
            get_autostart,
            set_autostart,
            get_update_status,
            check_for_updates,
            install_update,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let cfg = config::load(&handle);
            app.manage(AppState::new(cfg.clone()));

            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_always_on_top(cfg.always_on_top);
            }
            if let Some(win) = app.get_webview_window("pip") {
                let _ = win.set_always_on_top(cfg.pip_always_on_top);
            }

            tray::build(&handle)?;
            spawn_poller(handle.clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                match window.label() {
                    // Tray app convention: closing the widget hides it.
                    "main" | "pip" | "settings" => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    _ => {}
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Active Frequency");
}
