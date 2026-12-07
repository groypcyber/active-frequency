const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const el = {
  settingsVer: document.getElementById("settingsVer"),
  optPin: document.getElementById("optPin"),
  optPipPin: document.getElementById("optPipPin"),
  optDock: document.getElementById("optDock"),
  optFade: document.getElementById("optFade"),
  optNotify: document.getElementById("optNotify"),
  optAutoLaunchLive: document.getElementById("optAutoLaunchLive"),
  optAutostart: document.getElementById("optAutostart"),
  pollSeg: document.getElementById("pollSeg"),
  btnSnap: document.getElementById("btnSnap"),
  btnRumble: document.getElementById("btnRumble"),
  btnUpdate: document.getElementById("btnUpdate"),
  updateLabel: document.getElementById("updateLabel"),
  btnQuit: document.getElementById("btnQuit"),
};

let appConfig = null;
let appVersion = "1.0.0";
let pendingUpdateVersion = null;
let isCheckingOrInstalling = false;
let latestStreamUrl = "https://rumble.com/c/nickjfuentes";

function resolveVerdict(status) {
  if (!status) return "unconfirmed";
  const v = status.show_verdict;
  if (v === "live" || v === "pre_live" || v === "yes" || v === "members_only" || v === "no" || v === "unconfirmed") {
    return v;
  }
  switch (status.state) {
    case "live":
      return "live";
    case "pre_live":
      return "pre_live";
    case "scheduled":
      return "yes";
    case "members_only":
      return "members_only";
    case "no_show":
      return "no";
    default:
      return "unconfirmed";
  }
}

function applyStatusTheme(status) {
  if (!status) return;
  document.body.dataset.verdict = resolveVerdict(status);
  if (status.stream_url) {
    latestStreamUrl = status.stream_url;
  }
}

function applyConfigToUi(cfg) {
  if (!cfg) return;
  appConfig = cfg;
  el.optPin.checked = !!cfg.always_on_top;
  el.optPipPin.checked = cfg.pip_always_on_top !== false;
  el.optDock.checked = !!cfg.magnetic_dock;
  el.optFade.checked = !!cfg.fade_when_idle;
  el.optNotify.checked = !!(cfg.notify_on_live || cfg.notify_on_prelive || cfg.notify_on_schedule);
  el.optAutoLaunchLive.checked = cfg.auto_launch_on_live_post !== false;

  el.pollSeg.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.secs) === Number(cfg.poll_interval_secs));
  });
}

async function persistConfigPatch(patch) {
  if (!appConfig) return;
  const next = { ...appConfig, ...patch };
  appConfig = await invoke("save_config", { newConfig: next });
  applyConfigToUi(appConfig);
}

// Toggle controls
el.optPin.addEventListener("change", () => persistConfigPatch({ always_on_top: el.optPin.checked }));
el.optPipPin.addEventListener("change", async () => {
  const enabled = el.optPipPin.checked;
  try {
    await invoke("set_pip_always_on_top", { enabled });
  } catch (_) {
    await persistConfigPatch({ pip_always_on_top: enabled });
  }
});
el.optDock.addEventListener("change", () => persistConfigPatch({ magnetic_dock: el.optDock.checked }));
el.optFade.addEventListener("change", () => persistConfigPatch({ fade_when_idle: el.optFade.checked }));
el.optNotify.addEventListener("change", () => {
  const on = el.optNotify.checked;
  persistConfigPatch({ notify_on_live: on, notify_on_prelive: on, notify_on_schedule: on });
});
el.optAutoLaunchLive.addEventListener("change", () => {
  persistConfigPatch({ auto_launch_on_live_post: el.optAutoLaunchLive.checked });
});
el.optAutostart.addEventListener("change", async () => {
  try {
    const enabled = await invoke("set_autostart", { enabled: el.optAutostart.checked });
    el.optAutostart.checked = enabled;
  } catch (_) {}
});

el.pollSeg.querySelectorAll("button").forEach((btn) => {
  btn.addEventListener("click", () => {
    persistConfigPatch({ poll_interval_secs: Number(btn.dataset.secs) });
  });
});

// Clean hoverable action rows
el.btnSnap.addEventListener("click", async () => {
  await invoke("snap_to_corner");
  invoke("close_settings_popup").catch(() => {});
});

el.btnRumble.addEventListener("click", async () => {
  await invoke("open_external", { url: latestStreamUrl });
  invoke("close_settings_popup").catch(() => {});
});

el.btnUpdate.addEventListener("click", async () => {
  if (isCheckingOrInstalling) return;

  if (pendingUpdateVersion) {
    isCheckingOrInstalling = true;
    el.updateLabel.textContent = "Downloading & verifying SHA-256…";
    el.btnUpdate.classList.add("highlight");
    try {
      await invoke("install_update");
      el.updateLabel.textContent = `Installing v${pendingUpdateVersion}…`;
    } catch (_) {
      isCheckingOrInstalling = false;
      el.updateLabel.textContent = "Update failed — click to retry";
    }
    return;
  }

  isCheckingOrInstalling = true;
  el.updateLabel.textContent = "Checking for updates…";
  el.btnUpdate.classList.remove("highlight");
  try {
    const res = await invoke("check_for_updates");
    if (res && res.has_update) {
      pendingUpdateVersion = res.latest_version;
      el.updateLabel.textContent = `Update to v${res.latest_version} ↑`;
      el.btnUpdate.classList.add("highlight");
    } else {
      const ver = (res && res.current_version) || appVersion;
      el.updateLabel.textContent = `Up to date (v${ver})`;
      setTimeout(() => {
        if (!pendingUpdateVersion && !isCheckingOrInstalling) {
          el.updateLabel.textContent = `Check for Updates (v${appVersion})`;
        }
      }, 3500);
    }
  } catch (_) {
    el.updateLabel.textContent = "Couldn't reach update server";
    setTimeout(() => {
      if (!pendingUpdateVersion && !isCheckingOrInstalling) {
        el.updateLabel.textContent = `Check for Updates (v${appVersion})`;
      }
    }, 3500);
  } finally {
    isCheckingOrInstalling = false;
  }
});

el.btnQuit.addEventListener("click", () => {
  invoke("quit_app");
});

// Dismiss cleanly on Escape & block browser context menu
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    invoke("close_settings_popup").catch(() => {});
  }
});

document.addEventListener("contextmenu", (e) => {
  e.preventDefault();
});

function applyUpdateAvailable(res) {
  if (res && res.has_update && res.latest_version) {
    pendingUpdateVersion = res.latest_version;
    if (!isCheckingOrInstalling) {
      el.updateLabel.textContent = `Update to v${res.latest_version} ↑`;
    }
    el.btnUpdate.classList.add("highlight");
  }
}

function applyUpdateProgress(payload) {
  const p = payload || {};
  const phase = (p.phase || "").toLowerCase();
  if (p.version) pendingUpdateVersion = p.version;
  if (phase === "downloading" || phase === "verifying" || phase === "installing") {
    isCheckingOrInstalling = true;
    el.updateLabel.textContent = p.message || "Updating…";
    el.btnUpdate.classList.add("highlight");
  } else if (phase === "error") {
    isCheckingOrInstalling = false;
    el.updateLabel.textContent = p.message || "Update failed — click to retry";
    el.btnUpdate.classList.add("highlight");
  }
}

// Stay synced with live config, status & OTA broadcasts from Rust
listen("config-update", (e) => applyConfigToUi(e.payload));
listen("status-update", (e) => applyStatusTheme(e.payload));
listen("update-available", (e) => applyUpdateAvailable(e.payload));
listen("update-progress", (e) => applyUpdateProgress(e.payload));

async function init() {
  const [cfg, status, ver, auto, upd, caps] = await Promise.all([
    invoke("get_config"),
    invoke("get_status"),
    invoke("get_app_version"),
    invoke("get_autostart").catch(() => false),
    invoke("get_update_status").catch(() => null),
    invoke("get_platform_capabilities").catch(() => null),
  ]);

  if (caps && typeof caps === "object") {
    const isLinux = (caps.os || "").toLowerCase() === "linux";
    document.body.classList.toggle("platform-linux", isLinux);
    document.body.classList.toggle("linux-wayland", isLinux && !!caps.isWayland);
    if (caps.isWayland || caps.supportsMagneticDock === false) {
      el.optDock.disabled = true;
      const dockRow = el.optDock.closest(".setting-row");
      if (dockRow) {
        dockRow.style.opacity = "0.48";
        dockRow.title = "Window placement is managed by your Wayland compositor";
      }
      if (el.btnSnap) {
        el.btnSnap.disabled = true;
        el.btnSnap.style.opacity = "0.45";
        el.btnSnap.title = "Window snapping is managed by your Wayland compositor";
      }
    }
  }

  appVersion = ver || "2.0.0";
  if (el.settingsVer) {
    el.settingsVer.textContent = `AF // v${appVersion}`;
  }
  el.updateLabel.textContent = `Check for Updates (v${appVersion})`;
  el.optAutostart.checked = !!auto;
  applyConfigToUi(cfg);
  applyStatusTheme(status);
  if (upd && upd.has_update) {
    applyUpdateAvailable(upd);
  }
}

init();
