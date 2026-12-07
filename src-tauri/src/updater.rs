//! Custom SHA-256-verified OTA updater.
//!
//! The updater fetches `https://active-frequency.pages.dev/latest.json`,
//! downloads one `.exe` part on Windows or five 18 MB AppImage parts on Linux,
//! concatenates them, verifies the published SHA-256 digest, stages the
//! artifact and relaunches.
//!
//! The manifest shape is defined by `crate::model::RemoteManifest`.

use crate::model::{RemoteManifest, UpdateCheckResult, UpdateProgressPayload};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const LATEST_JSON: &str = "https://active-frequency.pages.dev/latest.json";

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("ActiveFrequency/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())
}

pub async fn fetch_manifest() -> Result<RemoteManifest, String> {
    let client = http_client()?;
    let url = format!("{LATEST_JSON}?t={}", chrono::Utc::now().timestamp_millis());
    let resp = client
        .get(&url)
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("manifest HTTP {}", resp.status()));
    }
    resp.json::<RemoteManifest>()
        .await
        .map_err(|e| e.to_string())
}

pub async fn check(app: &AppHandle) -> Result<UpdateCheckResult, String> {
    let manifest = fetch_manifest().await?;
    Ok(evaluate(app, &manifest))
}

pub fn evaluate(app: &AppHandle, manifest: &RemoteManifest) -> UpdateCheckResult {
    let current = app.package_info().version.to_string();
    let has_update = match (
        semver::Version::parse(&current),
        semver::Version::parse(&manifest.version),
    ) {
        (Ok(a), Ok(b)) => b > a,
        _ => manifest.version != current,
    };

    let download_url = if cfg!(target_os = "windows") {
        manifest
            .download_url
            .clone()
            .or_else(|| manifest.parts_win.clone())
    } else if cfg!(target_os = "macos") {
        manifest.macos_dmg_url.clone()
    } else {
        manifest
            .linux_appimage_url
            .clone()
            .or_else(|| manifest.linux_deb_url.clone())
    };

    UpdateCheckResult {
        has_update,
        current_version: current,
        latest_version: manifest.version.clone(),
        download_url,
        notes: manifest.notes_url.clone(),
    }
}

fn emit(
    app: &AppHandle,
    phase: &str,
    message: impl Into<String>,
    version: &str,
    percent: Option<f64>,
) {
    let _ = app.emit(
        "update-progress",
        UpdateProgressPayload {
            phase: phase.into(),
            message: message.into(),
            version: version.into(),
            percent,
        },
    );
}

/// Download every part, concatenate, and verify SHA-256.
async fn download_parts(
    app: &AppHandle,
    parts: &[String],
    expected_sha: &str,
    version: &str,
) -> Result<Vec<u8>, String> {
    if parts.is_empty() {
        return Err("manifest has no parts for this platform".into());
    }
    let client = http_client()?;

    // Size is unknown until headers arrive; use part count for coarse progress.
    let mut buffer: Vec<u8> = Vec::new();
    for (idx, url) in parts.iter().enumerate() {
        emit(
            app,
            "downloading",
            format!("Downloading part {}/{}…", idx + 1, parts.len()),
            version,
            Some((idx as f64 / parts.len() as f64) * 90.0),
        );
        let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {} for {url}", resp.status()));
        }
        let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
        buffer.extend_from_slice(&bytes);
    }

    emit(app, "verifying", "Verifying SHA-256…", version, Some(95.0));
    let mut hasher = Sha256::new();
    hasher.update(&buffer);
    let got = hex::encode(hasher.finalize());
    if !got.eq_ignore_ascii_case(expected_sha) {
        return Err(format!(
            "Update integrity check failed (SHA-256 mismatch). expected {expected_sha}, got {got}"
        ));
    }
    Ok(buffer)
}

pub async fn install(app: &AppHandle) -> Result<(), String> {
    let manifest = fetch_manifest().await?;
    let version = manifest.version.clone();

    let result = install_inner(app, &manifest).await;
    match &result {
        Ok(()) => emit(
            app,
            "done",
            format!("Restarting into v{version}…"),
            &version,
            Some(100.0),
        ),
        Err(err) => emit(app, "error", err.clone(), &version, None),
    }
    result
}

async fn install_inner(app: &AppHandle, manifest: &RemoteManifest) -> Result<(), String> {
    let version = manifest.version.clone();

    #[cfg(target_os = "windows")]
    {
        let (parts, sha) = (
            manifest.parts_win.iter().cloned().collect::<Vec<_>>(),
            manifest.sha256_win.clone().unwrap_or_default(),
        );
        if parts.is_empty() {
            return Err("No Windows update part published.".into());
        }
        let bytes = download_parts(app, &parts, &sha, &version).await?;
        emit(app, "installing", "Staging update…", &version, Some(97.0));
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let staged = exe.with_extension("exe.new");
        std::fs::write(&staged, &bytes).map_err(|e| e.to_string())?;
        let script = format!(
            "timeout /t 1 /nobreak >nul & move /Y \"{}\" \"{}\" & start \"\" \"{}\"",
            staged.display(),
            exe.display(),
            exe.display()
        );
        std::process::Command::new("cmd")
            .args(["/C", &script])
            .spawn()
            .map_err(|e| e.to_string())?;
        app.exit(0);
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let Some(url) = manifest.macos_dmg_url.clone() else {
            return Err("No macOS DMG published.".into());
        };
        emit(
            app,
            "downloading",
            "Downloading Universal DMG…",
            &version,
            Some(20.0),
        );
        let client = http_client()?;
        let bytes = client
            .get(&url)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .bytes()
            .await
            .map_err(|e| e.to_string())?;
        let path = std::env::temp_dir().join(format!("ActiveFrequency-{version}.dmg"));
        std::fs::write(&path, &bytes[..]).map_err(|e| e.to_string())?;
        emit(app, "installing", "Opening DMG…", &version, Some(97.0));
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        let (parts, sha) = (
            manifest.parts_linux_x64.clone(),
            manifest.sha256_linux_x64.clone().unwrap_or_default(),
        );
        let appimage = std::env::var("APPIMAGE").ok();
        let Some(target) = appimage else {
            // .deb / .rpm installs cannot self-replace safely.
            emit(
                app,
                "error",
                "Self-update is only automatic for the AppImage build. Please update via your package manager.",
                &version,
                None,
            );
            return Err("deb/rpm update must be performed manually".into());
        };
        let bytes = download_parts(app, &parts, &sha, &version).await?;
        emit(app, "installing", "Staging AppImage…", &version, Some(97.0));
        let staged = PathBuf::from(format!("{target}.new"));
        {
            let mut file = std::fs::File::create(&staged).map_err(|e| e.to_string())?;
            file.write_all(&bytes).map_err(|e| e.to_string())?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755));
        }
        // Detach, wait for this process to exit, swap, relaunch.
        std::process::Command::new("sh")
            .arg("-c")
            .arg("sleep 1; mv -f \"$1\" \"$2\"; chmod +x \"$2\"; \"$2\" >/dev/null 2>&1 &")
            .arg("sh")
            .arg(&staged)
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
        app.exit(0);
        return Ok(());
    }

    #[allow(unreachable_code)]
    Err("Unsupported platform".into())
}
