//! Window lifecycle, docking and settings-popup placement.
//!
//! Three windows are declared in `tauri.conf.json`:
//!   * `main`     -> `index.html`   (364x162 compact widget)
//!   * `pip`      -> `pip.html`     (persistent stream player)
//!   * `settings` -> `settings.html`(popup, hidden by default)
//!
//! The frontend drives geometry through `set_widget_size`, `sync_docked_player`
//! and `set_docked_player_layout`, so that logic lives here instead of in JS.

use crate::model::PipStatePayload;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

pub fn main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())
}

pub fn pip_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("pip")
        .ok_or_else(|| "pip window not found".to_string())
}

pub fn settings_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("settings")
        .ok_or_else(|| "settings window not found".to_string())
}

/// Height of the PiP window for a given logical width: 16:9 video + 40px bar.
pub fn pip_height_for_width(width: f64) -> f64 {
    (width * 9.0 / 16.0 + 40.0).round()
}

pub fn emit_pip(app: &AppHandle, state: &PipStatePayload) {
    let _ = app.emit("pip-state", state.clone());
}

pub fn set_main_size(app: &AppHandle, width: f64, height: f64) -> Result<(), String> {
    let win = main_window(app)?;
    win.set_size(tauri::LogicalSize::new(width, height))
        .map_err(|e| e.to_string())
}

/// Place the docked player directly under (or above) the main widget.
pub fn dock_player(app: &AppHandle, state: &mut PipStatePayload) -> Result<(), String> {
    let main = main_window(app)?;
    let pip = pip_window(app)?;

    let pos = main.outer_position().map_err(|e| e.to_string())?;
    let size = main.outer_size().map_err(|e| e.to_string())?;
    let scale = main.scale_factor().unwrap_or(1.0);

    let width = size.width as f64 / scale;
    let height = pip_height_for_width(width);

    if !state.micro {
        pip.set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
    } else {
        pip.set_size(tauri::LogicalSize::new(width, 40.0))
            .map_err(|e| e.to_string())?;
    }

    let pip_physical_height = if state.micro {
        (40.0 * scale) as i32
    } else {
        (height * scale) as i32
    };
    let y = if state.docked_side == "above" {
        pos.y - pip_physical_height
    } else {
        pos.y + size.height as i32
    };

    pip.set_position(PhysicalPosition::new(pos.x, y))
        .map_err(|e| e.to_string())?;
    pip.show().map_err(|e| e.to_string())?;
    state.mode = "docked".into();
    state.open = true;
    state.mag_docked = true;
    emit_pip(app, state);
    Ok(())
}

/// Detached PiP: restore persisted free-floating bounds.
pub fn detach_player(
    app: &AppHandle,
    state: &mut PipStatePayload,
    x: Option<i32>,
    y: Option<i32>,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<(), String> {
    let pip = pip_window(app)?;
    let w = width.unwrap_or(364).max(240) as f64;
    let h = height
        .map(|v| v as f64)
        .unwrap_or_else(|| pip_height_for_width(w));
    pip.set_size(tauri::LogicalSize::new(w, h))
        .map_err(|e| e.to_string())?;
    if let (Some(x), Some(y)) = (x, y) {
        pip.set_position(PhysicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
    }
    pip.show().map_err(|e| e.to_string())?;
    state.mode = "detached".into();
    state.open = true;
    state.mag_docked = false;
    emit_pip(app, state);
    Ok(())
}

pub fn hide_player(app: &AppHandle, state: &mut PipStatePayload) -> Result<(), String> {
    let pip = pip_window(app)?;
    pip.hide().map_err(|e| e.to_string())?;
    state.mode = "hidden".into();
    state.open = false;
    state.mag_docked = false;
    emit_pip(app, state);
    Ok(())
}

/// Position the settings popup to the right of the widget, clamped to screen.
pub fn show_settings(app: &AppHandle, visible: bool) -> Result<(), String> {
    let win = settings_window(app)?;
    if visible {
        if let Ok(main) = main_window(app) {
            if let (Ok(pos), Ok(size), Ok(scale)) = (
                main.outer_position(),
                main.outer_size(),
                main.scale_factor(),
            ) {
                let x = pos.x + size.width as i32 + (8.0 * scale) as i32;
                let y = pos.y;
                let _ = win.set_position(PhysicalPosition::new(x, y));
            }
        }
        win.show().map_err(|e| e.to_string())?;
        win.set_focus().map_err(|e| e.to_string())?;
    } else {
        win.hide().map_err(|e| e.to_string())?;
    }
    let _ = app.emit("settings-visibility", visible);
    Ok(())
}

pub fn toggle_settings(app: &AppHandle) -> Result<bool, String> {
    let win = settings_window(app)?;
    let visible = win.is_visible().unwrap_or(false);
    show_settings(app, !visible)?;
    Ok(!visible)
}

/// Clamp a position so the window stays on the nearest monitor.
pub fn clamp_to_monitor(app: &AppHandle, p: PhysicalPosition<i32>) -> PhysicalPosition<i32> {
    let Ok(win) = main_window(app) else { return p };
    let Ok(Some(monitor)) = win.current_monitor() else {
        return p;
    };
    let pos = monitor.position();
    let size = monitor.size();
    let win_size = win.outer_size().unwrap_or(PhysicalSize::new(364, 162));
    let max_x = pos.x + size.width as i32 - win_size.width as i32;
    let max_y = pos.y + size.height as i32 - win_size.height as i32;
    PhysicalPosition::new(
        p.x.clamp(pos.x, max_x.max(pos.x)),
        p.y.clamp(pos.y, max_y.max(pos.y)),
    )
}
