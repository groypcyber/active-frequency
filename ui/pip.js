const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { getCurrentWindow } = window.__TAURI__.window;

const appWindow = getCurrentWindow();

const el = {
  pipShell: document.getElementById("pipShell"),
  pipTopbar: document.getElementById("pipTopbar"),
  pipDragZone: document.getElementById("pipDragZone"),
  pipAgeBadge: document.getElementById("pipAgeBadge"),
  pipAgeText: document.getElementById("pipAgeText"),
  btnPipMute: document.getElementById("btnPipMute"),
  sizeSegmented: document.getElementById("sizeSegmented"),
  btnMicroPlayer: document.getElementById("btnMicroPlayer"),
  btnPlayerSize: document.getElementById("btnPlayerSize"),
  playerSizeLabel: document.getElementById("playerSizeLabel"),
  btnPopOut: document.getElementById("btnPopOut"),
  btnPipPin: document.getElementById("btnPipPin"),
  btnPipDock: document.getElementById("btnPipDock"),
  btnPipReload: document.getElementById("btnPipReload"),
  btnPipRumble: document.getElementById("btnPipRumble"),
  btnPipClose: document.getElementById("btnPipClose"),
  pipFrame: document.getElementById("pipFrame"),
  pipPlaceholder: document.getElementById("pipPlaceholder"),
  pipPlaceholderText: document.getElementById("pipPlaceholderText"),
  btnPipFallbackOpen: document.getElementById("btnPipFallbackOpen"),
};

const PLAYER_SIZE_LABELS = {
  normal: "Small",
  medium: "Medium",
  large: "Large",
};

let pipState = {
  mode: "hidden", // "hidden" | "docked" | "detached"
  docked_side: "none", // "none" | "below" | "above"
  mag_docked: false,
  open: false,
  embed_url: null,
  stream_url: "https://rumble.com/c/nickjfuentes",
  title: null,
  is_replay: false,
  age_label: null,
  muted: false,
  always_on_top: true,
  verdict: "unconfirmed",
  player_size: "normal",
  micro: false,
};

let loadedEmbedUrl = null;
let autoplayTimers = [];
let isMuted = false;
let adMuted = false;
let adMuteWatchdog = null;
const AD_MUTE_WATCHDOG_MS = 2200;
let isPipPhysicsDragging = false;
let pendingTearOff = null;
let activeDragPointerId = null;
let lastCursorUpdateMs = 0;
const TEAR_OFF_THRESHOLD_PX = 6;
let platformCaps = {
  os: "windows",
  isWayland: false,
  supportsCustomDrag: true,
  supportsMagneticDock: true,
  supportsAlwaysOnTop: true,
  isAppImage: false,
};

// =========================================================
// VERDICT, BADGE & DOCKED LAYOUT UI SYNC
// =========================================================
function normalizeVerdict(raw) {
  if (
    raw === "live" ||
    raw === "pre_live" ||
    raw === "yes" ||
    raw === "members_only" ||
    raw === "no" ||
    raw === "unconfirmed"
  ) {
    return raw;
  }
  switch (raw) {
    case "scheduled":
      return "yes";
    case "no_show":
      return "no";
    default:
      return "unconfirmed";
  }
}

function applyVerdictTheme(verdict) {
  const v = normalizeVerdict(verdict);
  pipState.verdict = v;
  document.body.dataset.verdict = v;
  renderAgeBadge();
}

function renderAgeBadge() {
  const v = pipState.verdict || "unconfirmed";
  el.pipAgeBadge.classList.remove("live", "prelive");
  if (v === "live") {
    el.pipAgeBadge.classList.add("live");
    el.pipAgeText.textContent = "Live";
  } else if (v === "pre_live") {
    el.pipAgeBadge.classList.add("prelive");
    el.pipAgeText.textContent = "Soon";
  } else if (pipState.age_label) {
    el.pipAgeText.textContent = pipState.age_label;
  } else {
    el.pipAgeText.textContent = pipState.is_replay ? "Replay" : "Rumble";
  }
}

function applyDockedLayoutUi(playerSize, micro) {
  const sz = playerSize === "medium" || playerSize === "large" ? playerSize : "normal";
  const isMicro = !!micro;
  pipState.player_size = sz;
  pipState.micro = isMicro;

  document.body.dataset.playerSize = sz;
  document.body.dataset.micro = String(isMicro);

  el.btnMicroPlayer.classList.toggle("active", isMicro);
  el.btnMicroPlayer.setAttribute("aria-pressed", String(isMicro));
  el.btnMicroPlayer.title = isMicro
    ? "Exit Microplayer — show video"
    : "Microplayer — hide video, keep audio & controls";

  el.sizeSegmented.classList.toggle("micro-on", isMicro);
  el.sizeSegmented.classList.toggle("size-medium", sz === "medium");
  el.sizeSegmented.classList.toggle("size-large", sz === "large");
  el.btnPlayerSize.dataset.size = sz;
  el.playerSizeLabel.textContent = PLAYER_SIZE_LABELS[sz] || "Small";
}

function applyPinUi(enabled) {
  const pinned = enabled !== false;
  pipState.always_on_top = pinned;
  el.btnPipPin.classList.toggle("active", pinned);
  el.btnPipPin.setAttribute("aria-pressed", String(pinned));
  el.btnPipPin.title = pinned
    ? "PiP Above Windows (ON) — independent of widget"
    : "PiP Above Windows (OFF) — click to pin above other windows";
}

// =========================================================
// RUMBLE EMBED (ZERO-RELOAD LIFECYCLE), MUTE & AD-MUTE WATCHDOG
// =========================================================
function postToRumble(cmd, extra = {}) {
  try {
    el.pipFrame.contentWindow?.postMessage({ afCmd: cmd, ...extra }, "*");
  } catch (_) {}
}

function clearAutoplayKick() {
  for (const tid of autoplayTimers) {
    clearTimeout(tid);
  }
  autoplayTimers = [];
}

function scheduleAutoplayKick() {
  clearAutoplayKick();
  if (pipState.mode === "hidden" || !loadedEmbedUrl) return;
  const delays = [0, 400, 1000, 2000, 3500];
  for (const ms of delays) {
    const tid = setTimeout(() => {
      if (pipState.mode === "hidden" || !loadedEmbedUrl) {
        clearAutoplayKick();
        return;
      }
      postToRumble("play", { autoplay: true });
    }, ms);
    autoplayTimers.push(tid);
  }
}

function syncEffectivePipMute() {
  const hiddenSilence = pipState.mode === "hidden";
  invoke("set_pip_webview_muted", { muted: hiddenSilence || isMuted || adMuted }).catch(() => {});
}

function clearAdMute() {
  if (adMuteWatchdog) {
    clearTimeout(adMuteWatchdog);
    adMuteWatchdog = null;
  }
  if (adMuted) {
    adMuted = false;
    syncEffectivePipMute();
  }
}

function applyMuteUi() {
  el.btnPipMute.classList.toggle("muted", isMuted);
  el.btnPipMute.setAttribute("aria-pressed", String(isMuted));
  el.btnPipMute.title = isMuted ? "Unmute Stream" : "Mute Stream";
  syncEffectivePipMute();
  postToRumble("mute", { muted: isMuted });
}

function toggleMute() {
  isMuted = !isMuted;
  pipState.muted = isMuted;
  if (!isMuted) {
    clearAdMute();
  }
  applyMuteUi();
}

function loadEmbedIfNeeded(embedUrl, forceReload = false) {
  const cleanUrl = (embedUrl || "").trim();
  if (!cleanUrl) {
    clearAutoplayKick();
    clearAdMute();
    if (loadedEmbedUrl) {
      postToRumble("pause");
      el.pipFrame.src = "about:blank";
      loadedEmbedUrl = null;
    }
    el.pipPlaceholderText.textContent =
      "No Rumble video available yet — open the channel directly or refresh when live.";
    el.pipPlaceholder.classList.remove("hidden");
    return false;
  }

  el.pipPlaceholder.classList.add("hidden");
  if (!forceReload && loadedEmbedUrl === cleanUrl) {
    return false; // ZERO-RELOAD invariant: never touch iframe.src when URL is unchanged!
  }

  clearAutoplayKick();
  clearAdMute();
  syncEffectivePipMute();
  const sep = cleanUrl.includes("?") ? "&" : "?";
  el.pipFrame.src = `${cleanUrl}${sep}pub=4&autoplay=2`;
  loadedEmbedUrl = cleanUrl;
  return true;
}

el.pipFrame.addEventListener("load", () => {
  if (pipState.mode === "hidden") {
    clearAutoplayKick();
    postToRumble("pause");
    return;
  }
  if (isMuted) {
    postToRumble("mute", { muted: true });
    setTimeout(() => {
      if (isMuted) postToRumble("mute", { muted: true });
    }, 350);
  }
  scheduleAutoplayKick();
});

// =========================================================
// UNIFIED PIP STATE HANDLER (HIDDEN / DOCKED / DETACHED)
// =========================================================
function applyPipState(payload) {
  if (!payload || typeof payload !== "object") return;

  const prevMode = pipState.mode;
  const nextMode =
    payload.mode === "docked" || payload.mode === "detached" || payload.mode === "hidden"
      ? payload.mode
      : payload.open
      ? "detached"
      : "hidden";

  const nextDockedSide =
    nextMode === "docked"
      ? payload.docked_side === "above"
        ? "above"
        : "below"
      : "none";

  const nextMagDocked = nextMode === "detached" && !!payload.mag_docked;

  pipState = {
    ...pipState,
    ...payload,
    mode: nextMode,
    docked_side: nextDockedSide,
    mag_docked: nextMagDocked,
    open: nextMode !== "hidden",
  };

  document.body.dataset.mode = nextMode === "hidden" ? "docked" : nextMode;
  document.body.dataset.dockedSide = nextDockedSide;
  document.body.dataset.magDocked = String(nextMagDocked);
  if (nextMode === "hidden" && (isPipPhysicsDragging || pendingTearOff)) {
    releasePipPhysicsDrag();
  }
  el.pipDragZone.title =
    nextMode === "detached"
      ? nextMagDocked
        ? "Magnetically docked to widget — drag to detach"
        : "Drag to move Picture-in-Picture"
      : nextMode === "docked"
      ? "Drag toolbar to detach into Picture-in-Picture"
      : "";

  if (payload.verdict) {
    applyVerdictTheme(payload.verdict);
  } else {
    renderAgeBadge();
  }

  applyDockedLayoutUi(payload.player_size ?? pipState.player_size, payload.micro ?? pipState.micro);

  if (typeof payload.always_on_top === "boolean") {
    applyPinUi(payload.always_on_top);
  }

  if (typeof payload.muted === "boolean" && payload.muted !== isMuted) {
    isMuted = payload.muted;
  }

  if (nextMode === "hidden") {
    // Pause & mute webview cleanly WITHOUT destroying iframe so re-opening resumes instantly!
    clearAutoplayKick();
    clearAdMute();
    if (loadedEmbedUrl) {
      postToRumble("pause");
    }
    if (document.activeElement === el.pipFrame) {
      try { el.pipFrame.blur(); } catch (_) {}
    }
    syncEffectivePipMute();
    return;
  }

  // Docked or Detached: restore audio state & ensure embed is loaded (zero reload on Dock ↔ PiP!)
  applyMuteUi();
  const targetUrl = (payload.embed_url || "").trim();
  const hadSameEmbed = !!(loadedEmbedUrl && targetUrl && loadedEmbedUrl === targetUrl);

  const loadedNewEmbed = loadEmbedIfNeeded(targetUrl, false);

  // Kick autoplay on every fresh open (Hidden -> Docked/Detached) or new embed URL,
  // while preserving user's play/pause state across Dock <-> PiP and size toggles!
  if (prevMode === "hidden" || loadedNewEmbed || !hadSameEmbed) {
    scheduleAutoplayKick();
  }
}

// =========================================================
// FLUID PHYSICS DRAG (120Hz RUST SPRING/GLIDE/MAGNETISM +
// DOCKED TOOLBAR TEAR-OFF), 8-DIRECTION RESIZE & CONTROLS
// =========================================================
function releasePointerCaptureIfHeld() {
  if (activeDragPointerId !== null) {
    try {
      if (el.pipTopbar.hasPointerCapture(activeDragPointerId)) {
        el.pipTopbar.releasePointerCapture(activeDragPointerId);
      }
    } catch (_) {}
    activeDragPointerId = null;
  }
}

function startPipPhysicsDrag(screenX, screenY) {
  if (platformCaps.isWayland || !platformCaps.supportsCustomDrag) {
    pendingTearOff = null;
    releasePointerCaptureIfHeld();
    if (pipState.mode === "docked") {
      invoke("set_player_mode", { mode: "detached" })
        .then((st) => {
          if (st) applyPipState(st);
          appWindow.startDragging().catch(() => {});
        })
        .catch(() => {});
    } else {
      appWindow.startDragging().catch(() => {});
    }
    return;
  }

  isPipPhysicsDragging = true;
  pendingTearOff = null;
  lastCursorUpdateMs = 0;
  document.body.classList.add("pip-dragging");

  invoke("begin_pip_physics_drag")
    .then(() => {
      if (isPipPhysicsDragging && typeof screenX === "number" && typeof screenY === "number") {
        invoke("update_pip_physics_drag_cursor", { screenX, screenY }).catch(() => {});
      }
    })
    .catch(() => {
      isPipPhysicsDragging = false;
      releasePointerCaptureIfHeld();
      document.body.classList.remove("pip-dragging");
      if (pipState.mode === "detached") {
        appWindow.startDragging().catch(() => {});
      }
    });
}

function releasePipPhysicsDrag() {
  const wasDragging = isPipPhysicsDragging;
  pendingTearOff = null;
  isPipPhysicsDragging = false;
  releasePointerCaptureIfHeld();
  document.body.classList.remove("pip-dragging");
  if (wasDragging) {
    invoke("end_pip_physics_drag").catch(() => {});
  }
}

el.pipTopbar.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  if (pipState.mode !== "docked" && pipState.mode !== "detached") return;
  if (e.target.closest("button, a, input, .resize-handle")) return;

  e.preventDefault();
  activeDragPointerId = e.pointerId;
  try {
    el.pipTopbar.setPointerCapture(e.pointerId);
  } catch (_) {}

  if (pipState.mode === "detached") {
    startPipPhysicsDrag(e.screenX, e.screenY);
  } else {
    pendingTearOff = {
      pointerId: e.pointerId,
      startX: e.screenX,
      startY: e.screenY,
    };
  }
});

el.pipTopbar.addEventListener("pointermove", (e) => {
  if (pendingTearOff) {
    const dist = Math.hypot(
      e.screenX - pendingTearOff.startX,
      e.screenY - pendingTearOff.startY
    );
    if (dist >= TEAR_OFF_THRESHOLD_PX) {
      startPipPhysicsDrag(e.screenX, e.screenY);
    }
    return;
  }
  if (!isPipPhysicsDragging) return;
  const now = performance.now();
  if (now - lastCursorUpdateMs < 7) return;
  lastCursorUpdateMs = now;
  invoke("update_pip_physics_drag_cursor", {
    screenX: e.screenX,
    screenY: e.screenY,
  }).catch(() => {});
});

el.pipTopbar.addEventListener("pointerup", releasePipPhysicsDrag);
el.pipTopbar.addEventListener("pointercancel", releasePipPhysicsDrag);
el.pipTopbar.addEventListener("lostpointercapture", releasePipPhysicsDrag);
window.addEventListener("mouseup", releasePipPhysicsDrag);
window.addEventListener("blur", releasePipPhysicsDrag);

document.querySelectorAll(".resize-handle").forEach((handle) => {
  handle.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (pipState.mode !== "detached") return;
    e.preventDefault();
    e.stopPropagation();
    const dir = handle.dataset.dir;
    if (dir && typeof appWindow.startResizeDragging === "function") {
      appWindow.startResizeDragging(dir).catch(() => {});
    }
  });
});

el.btnPipMute.addEventListener("click", toggleMute);

el.btnMicroPlayer.addEventListener("click", () => {
  if (pipState.mode !== "docked") return;
  const nextMicro = !pipState.micro;
  applyDockedLayoutUi(pipState.player_size, nextMicro);
  invoke("set_docked_player_layout", {
    playerSize: pipState.player_size,
    micro: nextMicro,
  })
    .then((st) => {
      if (st) applyPipState(st);
    })
    .catch(() => {});
});

el.btnPlayerSize.addEventListener("click", () => {
  if (pipState.mode !== "docked") return;
  let nextSize = pipState.player_size;
  let nextMicro = false;
  if (!pipState.micro) {
    nextSize =
      pipState.player_size === "normal"
        ? "medium"
        : pipState.player_size === "medium"
        ? "large"
        : "normal";
  }
  applyDockedLayoutUi(nextSize, nextMicro);
  invoke("set_docked_player_layout", {
    playerSize: nextSize,
    micro: nextMicro,
  })
    .then((st) => {
      if (st) applyPipState(st);
    })
    .catch(() => {});
});

el.btnPopOut.addEventListener("click", () => {
  invoke("set_player_mode", { mode: "detached" })
    .then((st) => {
      if (st) applyPipState(st);
    })
    .catch(() => {});
});

el.btnPipPin.addEventListener("click", async () => {
  const next = !pipState.always_on_top;
  applyPinUi(next);
  try {
    const res = await invoke("set_pip_always_on_top", { enabled: next });
    if (typeof res === "boolean") applyPinUi(res);
  } catch (_) {}
});

el.btnPipDock.addEventListener("click", () => {
  invoke("set_player_mode", { mode: "docked" })
    .then((st) => {
      if (st) applyPipState(st);
    })
    .catch(() => {});
});

el.btnPipReload.addEventListener("click", () => {
  if (loadEmbedIfNeeded(pipState.embed_url || "", true) && pipState.mode !== "hidden") {
    scheduleAutoplayKick();
  }
});

function openRumbleExternal() {
  invoke("open_external", {
    url: pipState.stream_url || "https://rumble.com/c/nickjfuentes",
  }).catch(() => {});
}

el.btnPipRumble.addEventListener("click", openRumbleExternal);
el.btnPipFallbackOpen.addEventListener("click", openRumbleExternal);

el.btnPipClose.addEventListener("click", () => {
  clearAdMute();
  if (loadedEmbedUrl) postToRumble("pause");
  invoke("close_pip", { dockBack: false }).catch(() => {});
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && pipState.mode !== "hidden") {
    clearAdMute();
    if (loadedEmbedUrl) postToRumble("pause");
    invoke("close_pip", { dockBack: false }).catch(() => {});
  }
});

document.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  invoke("toggle_settings_popup").catch(() => {});
});

// Cross-origin Rumble bridge (settings, ad-mute watchdog, playback confirmation)
window.addEventListener("message", (e) => {
  if (!e.data || typeof e.data !== "object") return;
  if (e.data.afEvent === "open-settings") {
    invoke("toggle_settings_popup").catch(() => {});
  } else if (e.data.afEvent === "playback-started") {
    clearAutoplayKick();
  } else if (e.data.afEvent === "ad-mute") {
    if (e.data.muted) {
      adMuted = true;
      if (adMuteWatchdog) clearTimeout(adMuteWatchdog);
      adMuteWatchdog = setTimeout(() => {
        adMuteWatchdog = null;
        if (adMuted) {
          adMuted = false;
          syncEffectivePipMute();
          if (!isMuted && pipState.mode !== "hidden") {
            postToRumble("mute", { muted: false });
          }
        }
      }, AD_MUTE_WATCHDOG_MS);
      syncEffectivePipMute();
    } else {
      clearAdMute();
    }
  }
});

// =========================================================
// TAURI BACKEND EVENTS & BOOTSTRAP
// =========================================================
listen("pip-state", (e) => {
  applyPipState(e.payload);
});

listen("status-update", (e) => {
  const status = e.payload;
  if (!status) return;
  const v = status.show_verdict || status.state || "unconfirmed";
  applyVerdictTheme(v);
  if (status.stream_url) {
    pipState.stream_url = status.stream_url;
  }
  const rawAge = (status.stream_age_label || "").trim();
  if (rawAge && v !== "live" && v !== "pre_live") {
    pipState.age_label = rawAge.replace(/^replay\s*[·\-–—]\s*/i, "").trim() || "Replay";
    renderAgeBadge();
  }
  if (pipState.mode !== "hidden" && status.embed_url && status.embed_url !== loadedEmbedUrl) {
    pipState.embed_url = status.embed_url;
    loadEmbedIfNeeded(status.embed_url, false);
    scheduleAutoplayKick();
  }
});

listen("pip-autoplay", () => {
  if (pipState.mode !== "hidden" && loadedEmbedUrl) {
    scheduleAutoplayKick();
  }
});

listen("config-update", (e) => {
  const cfg = e.payload;
  if (cfg && typeof cfg.pip_always_on_top === "boolean") {
    applyPinUi(cfg.pip_always_on_top);
  }
});

async function init() {
  const [state, status, cfg, caps] = await Promise.all([
    invoke("get_pip_state").catch(() => null),
    invoke("get_status").catch(() => null),
    invoke("get_config").catch(() => null),
    invoke("get_platform_capabilities").catch(() => null),
  ]);

  if (caps && typeof caps === "object") {
    platformCaps = { ...platformCaps, ...caps };
    const isLinux = (platformCaps.os || "").toLowerCase() === "linux";
    document.body.classList.toggle("platform-linux", isLinux);
    document.body.classList.toggle("linux-wayland", isLinux && !!platformCaps.isWayland);
  }

  if (cfg && typeof cfg.pip_always_on_top === "boolean") {
    applyPinUi(cfg.pip_always_on_top);
  }
  if (status) {
    applyVerdictTheme(status.show_verdict || status.state || "unconfirmed");
    if (status.stream_url) pipState.stream_url = status.stream_url;
  }
  if (state) {
    applyPipState(state);
  }
}

init();
