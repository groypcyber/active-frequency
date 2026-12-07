//! System tray icon and menu.
//!
//! The menu exposes `@NickJFuentes`, `Show / Hide Widget`, `Open Stream Player`, `Always on Top`,
//! `Magnetic Corner Dock`, `Fade When Idle`, `Snap to Top-Right`,
//! `Open @isNickDoingAShow on X`, `Open Rumble Channel`,
//! `Open Telegram Feed`, `Open @nickjfuentes on X`, `Quit Active Frequency`.

use crate::config;
use crate::model::AppConfig;
use crate::AppState;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let cfg = app.state::<AppState>().config.lock().unwrap().clone();

    let toggle = MenuItem::with_id(
        app,
        "toggle-widget",
        "@NickJFuentes — Show / Hide Widget",
        true,
        None::<&str>,
    )?;
    let player = MenuItem::with_id(app, "open-player", "Open Stream Player", true, None::<&str>)?;
    let pin = CheckMenuItem::with_id(
        app,
        "always-on-top",
        "Always on Top",
        true,
        cfg.always_on_top,
        None::<&str>,
    )?;
    let dock = CheckMenuItem::with_id(
        app,
        "magnetic-dock",
        "Magnetic Corner Dock",
        true,
        cfg.magnetic_dock,
        None::<&str>,
    )?;
    let fade = CheckMenuItem::with_id(
        app,
        "fade-when-idle",
        "Fade When Idle",
        true,
        cfg.fade_when_idle,
        None::<&str>,
    )?;
    let snap = MenuItem::with_id(
        app,
        "snap-top-right",
        "Snap to Top-Right",
        true,
        None::<&str>,
    )?;
    let x_alt = MenuItem::with_id(
        app,
        "open-x-alt",
        "Open @isNickDoingAShow on X",
        true,
        None::<&str>,
    )?;
    let rumble = MenuItem::with_id(
        app,
        "open-rumble",
        "Open Rumble Channel",
        true,
        None::<&str>,
    )?;
    let telegram = MenuItem::with_id(
        app,
        "open-telegram",
        "Open Telegram Feed",
        true,
        None::<&str>,
    )?;
    let x = MenuItem::with_id(app, "open-x", "Open @nickjfuentes on X", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Active Frequency", true, None::<&str>)?;

    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let sep3 = PredefinedMenuItem::separator(app)?;

    let menu = Menu::new(app)?;
    menu.append(&toggle)?;
    menu.append(&player)?;
    menu.append(&sep1)?;
    menu.append(&pin)?;
    menu.append(&dock)?;
    menu.append(&fade)?;
    menu.append(&snap)?;
    menu.append(&sep2)?;
    menu.append(&x_alt)?;
    menu.append(&rumble)?;
    menu.append(&telegram)?;
    menu.append(&x)?;
    menu.append(&sep3)?;
    menu.append(&quit)?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Active Frequency")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle-widget" => toggle_widget(app),
            "open-player" => {
                let _ = app.emit("open-player", ());
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
            "always-on-top" => update_config(app, |c| c.always_on_top = !c.always_on_top),
            "magnetic-dock" => update_config(app, |c| c.magnetic_dock = !c.magnetic_dock),
            "fade-when-idle" => update_config(app, |c| c.fade_when_idle = !c.fade_when_idle),
            "snap-top-right" => snap_top_right(app),
            "open-x-alt" => open(app, "https://x.com/isNickDoingAShow"),
            "open-rumble" => open(app, "https://rumble.com/c/nickjfuentes"),
            "open-telegram" => open(app, "https://t.me/s/nickjfuentes"),
            "open-x" => open(app, "https://x.com/nickjfuentes"),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_widget(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;

    Ok(())
}

fn toggle_widget(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    if win.is_visible().unwrap_or(false) {
        let _ = win.hide();
    } else {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn snap_top_right(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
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
    let x = pos.x + size.width as i32 - win_size.width as i32 - 16;
    let y = pos.y + 16;
    let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
}

fn open(app: &AppHandle, url: &str) {
    let _ = app.opener().open_url(url, None::<&str>);
}

fn update_config(app: &AppHandle, f: impl FnOnce(&mut AppConfig)) {
    let state = app.state::<AppState>();
    let mut cfg = state.config.lock().unwrap();
    f(&mut cfg);
    let _ = config::save(app, &cfg);
    let snapshot = cfg.clone();
    drop(cfg);
    let _ = app.emit("config-update", snapshot);
}
