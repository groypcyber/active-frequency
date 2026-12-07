# Active Frequency

Active Frequency (A.F.) is a small, always-on-top desktop widget that tracks
Nick Fuentes' show across X, Telegram and Rumble, and plays the stream inline.

It is a Tauri 2 application: a Rust backend with three WebView windows and a
plain HTML/CSS/JavaScript frontend. There is no bundler, no framework and no
account system — just local files, a background poller and an embedded Rumble
player.

## Features

- Compact frosted-glass widget with a compact and expanded layout.
- Checks Telegram, Rumble and X/Twitter for live, pre-live and scheduled broadcasts.
- Docked player beneath the widget, or a free-floating picture-in-picture window.
- Tray menu, always-on-top, magnetic corner docking, idle fade and autostart.
- Local notifications when the show goes live.
- Settings stored in a single local JSON file.
- Built-in updater with SHA-256 verification of every download.

## Layout

```text
active-frequency/
├─ ui/                          # frontend loaded by the WebView (no build step)
│  ├─ index.html  app.js  styles.css        # main widget
│  ├─ pip.html    pip.js  pip.css           # stream player
│  └─ settings.html settings.js settings.css# settings popup
├─ src-tauri/
│  ├─ Cargo.toml
│  ├─ build.rs
│  ├─ tauri.conf.json           # windows, CSP, tray, bundle metadata
│  ├─ capabilities/default.json
│  ├─ icons/
│  └─ src/
│     ├─ main.rs                # calls active_frequency_lib::run()
│     ├─ lib.rs                 # app state, commands, tray, poller
│     ├─ model.rs               # shared serde types
│     ├─ config.rs              # settings.json persistence
│     ├─ status.rs              # polling and verdict classification
│     ├─ windows.rs             # docking, PiP and window placement
│     ├─ updater.rs             # SHA-256 verified OTA updater
│     ├─ tray.rs                # tray icon and menu
│     └─ rumble_bridge.js       # injected into the Rumble embed
├─ site/                        # static landing page and release manifest
└─ scripts/
   ├─ build-all.sh
   ├─ split-ota.sh
   └─ release-manifest.ps1
```

## How it works

Tauri runs one Rust process with three windows:

| Window | URL | Role |
|---|---|---|
| `main` | `index.html` | status widget; grows when the `01 Status` drawer or a docked player is open |
| `pip` | `pip.html` | persistent stream player, docked or detached; hosts the Rumble `<iframe>` |
| `settings` | `settings.html` | toggles, poll interval, autostart, updates, quit |

The frontend uses `window.__TAURI__` directly (`withGlobalTauri: true`) and plain
DOM APIs. There is no React/Vue/Svelte, no TypeScript and no `package.json`.

### Status polling

A background task polls the public sources on an interval (default 60 seconds,
configurable from Settings; the backend enforces a 15-second minimum). Each
pass makes three requests in parallel:

- `https://t.me/s/nickjfuentes` — public Telegram web preview, parsed for recent
  posts and show announcements.
- `https://rumble.com/c/nickjfuentes/livestreams` — parsed for the current embed
  ID and live indicators.
- `https://rumble.com/api/Media/oembed.json?url=...` — stream title, thumbnail
  and author metadata.

The result is classified as `live`, `pre_live`, `yes`, `members_only`, `no` or
`unconfirmed` and pushed to the frontend as a `status-update` event. When
auto-launch is enabled, a new live broadcast opens the player and raises a local
notification.

## Build

Requirements: Rust stable (1.77+) and the platform WebView stack.

```bash
cargo install tauri-cli --version "^2" --locked
cd src-tauri
cargo tauri dev          # runs ui/ directly
cargo tauri build        # installers for the host platform
```

### Linux dependencies

```bash
sudo apt install -y \
  build-essential pkg-config libssl-dev \
  libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev \
  libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev
```

The `.deb` and `.rpm` packages link against the system WebKitGTK, GTK and
AppIndicator libraries. The AppImage bundles the required GTK/WebKit stack.

### macOS

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
cd src-tauri
cargo tauri build --target universal-apple-darwin
```

Minimum system version is 11.0.

### Windows

MSVC toolchain and the WebView2 runtime. The release artifact is a standalone
`.exe` (`cargo tauri build --no-bundle`).

```powershell
cd src-tauri
cargo tauri build --no-bundle
```

## Configuration

Settings are written to the Tauri app-config directory under the bundle
identifier `com.wallstreetcoder.activefrequency`:

- Linux: `~/.config/com.wallstreetcoder.activefrequency/settings.json`
- Windows: `%APPDATA%\com.wallstreetcoder.activefrequency\settings.json`
- macOS: `~/Library/Application Support/com.wallstreetcoder.activefrequency/settings.json`

The file stores window toggles, poll interval, dock preferences and the last
window positions. No accounts, identifiers or analytics are involved.

## Updates

`latest.json` is the release manifest. The updater downloads the platform
parts, concatenates them in memory, verifies the published SHA-256 digest,
stages the artifact and relaunches:

- **Windows** — single `.exe` part, replaced after exit.
- **Linux** — five AppImage parts. Self-update is AppImage-only; `.deb` and
  `.rpm` installs are updated through the package manager.
- **macOS** — Universal DMG is downloaded and opened.

The manifest also carries direct download links for each platform:

```json
{
  "version": "2.1.1",
  "parts_win": "https://active-frequency.pages.dev/ota/v2.1.1/af-win.part0",
  "sha256_win": "…",
  "parts_linux_x64": ["…part0", "…part1", "…part2", "…part3", "…part4"],
  "sha256_linux_x64": "…",
  "download_url": "…/ActiveFrequency-Windows-x64.exe",
  "macos_dmg_url": "…/ActiveFrequency-macOS-Universal.dmg",
  "linux_appimage_url": "…/ActiveFrequency-Linux-x64.AppImage",
  "linux_deb_url": "…/ActiveFrequency-Linux-x64.deb",
  "linux_rpm_url": "…/ActiveFrequency-Linux-x64.rpm",
  "notes_url": "https://active-frequency.pages.dev/releases"
}
```

## Network access

The app talks only to the sources it displays and its own release host:

- `t.me`, `rumble.com` and the X/Twitter endpoints used for status checks.
- `active-frequency.pages.dev` for the update manifest and release downloads.
- `x.com`, `rumble.com` and `t.me` links opened in the default browser when
  selected from the tray or settings.

The embedded player is a normal Rumble iframe and loads its content from
Rumble. No telemetry, analytics or crash-reporting services are used.

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) for the
full text.
