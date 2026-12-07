const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { getCurrentWindow } = window.__TAURI__.window;

const appWindow = getCurrentWindow();

const el = {
  widget: document.getElementById("widget"),
  dragHeader: document.getElementById("dragHeader"),
  ditherCanvas: document.getElementById("ditherCanvas"),
  statusTitle: document.getElementById("statusTitle"),
  showTime: document.getElementById("showTime"),
  btnHeaderUpdate: document.getElementById("btnHeaderUpdate"),
  btnMin: document.getElementById("btnMin"),
  btnSettings: document.getElementById("btnSettings"),

  updateBanner: document.getElementById("updateBanner"),
  updateBannerText: document.getElementById("updateBannerText"),
  btnUpdateInstall: document.getElementById("btnUpdateInstall"),
  btnUpdateDismiss: document.getElementById("btnUpdateDismiss"),

  trayStream: document.getElementById("trayStream"),
  streamPill: document.getElementById("streamPill"),
  streamPillText: document.getElementById("streamPillText"),
  matrixStream: document.getElementById("matrixStream"),
  streamMid: document.getElementById("streamMid"),
  streamPreview: document.getElementById("streamPreview"),
  btnStreamChevron: document.getElementById("btnStreamChevron"),

  trayIntel: document.getElementById("trayIntel"),
  intelPill: document.getElementById("intelPill"),
  intelPillText: document.getElementById("intelPillText"),
  matrixStatus: document.getElementById("matrixStatus"),
  intelMid: document.getElementById("intelMid"),
  verdictReason: document.getElementById("verdictReason"),
  btnIntelChevron: document.getElementById("btnIntelChevron"),

  checkedTime: document.getElementById("checkedTime"),
  panelIntel: document.getElementById("panelIntel"),
  postsList: document.getElementById("postsList"),
};

// Main widget state (Rumble player lives exclusively in the unified persistent "pip" window)
let intelOpen = false;
let settingsPopupOpen = false;
let pipMode = "hidden"; // "hidden" | "docked" | "detached"
let pipDockedSide = "none"; // "none" | "below" | "above"
let pipMagDocked = false;
let pipPlayerSize = "normal"; // "normal" | "medium" | "large"
let pipMicro = false;
let pipMuted = false;
let normalStreamPreviewText = "Checking stream…";
let currentAgeLabel = "Replay";

let latestStatus = null;
let appConfig = null;
let platformCaps = {
  os: "windows",
  isWayland: false,
  supportsCustomDrag: true,
  supportsMagneticDock: true,
  supportsAlwaysOnTop: true,
  isAppImage: false,
};
let highlightedLiveAnnouncement = null;
let availableUpdate = null;
let updateBannerDismissed = false;
let updateInstallBusy = false;
let updateFailed = false;
const UPDATE_BANNER_HEIGHT = 38;
let layoutSeq = 0;
let currentVerdict = "unconfirmed";
let isReplayStream = false;
let isHovered = false;
let isSwooping = false;
let isPhysicsDragging = false;
let idleTimer = null;
let currentOpacity = 1.0;

// =========================================================
// FORMATTING HELPERS
// =========================================================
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

function formatCompactNumber(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  return Intl.NumberFormat().format(n);
}

function formatRelativeTime(iso) {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (diffSec < 45) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function formatCountdown(iso) {
  if (!iso) return null;
  const diffMs = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(diffMs)) return null;
  if (diffMs <= 0) return "soon";
  const totalMin = Math.ceil(diffMs / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `in ${h}h ${m}m` : `in ${m}m`;
}

function formatLocalShowTime(iso, fallbackLabel) {
  if (iso) {
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
  }
  const clean = (fallbackLabel || "").trim();
  if (!clean) return null;
  if (/^(tonight|show tonight|today|yes|confirmed|tbd|time tbd|starting soon|soon|pre[- ]?live|stream open|live|live now|waiting|no show)$/i.test(clean)) {
    return null;
  }
  return clean;
}

// =========================================================
// ENGINE A: HEADER BAYER 4×4 MATRIX-DITHER WAVE (~20 FPS)
// =========================================================
const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const DITHER_STATES = {
  live:         { rgb: [255, 46, 46],   crest: [255, 120, 73],  speed: 2.2,  amp: 0.92 },
  pre_live:     { rgb: [255, 138, 0],   crest: [255, 214, 10],  speed: 1.8,  amp: 0.86 },
  yes:          { rgb: [242, 219, 26],  crest: [255, 242, 117], speed: 1.15, amp: 0.82 },
  members_only: { rgb: [34, 197, 94],   crest: [134, 239, 172], speed: 1.35, amp: 0.80 },
  unconfirmed:  { rgb: [56, 189, 248],  crest: [167, 139, 250], speed: 1.45, amp: 0.74 },
  no:           { rgb: [122, 130, 142], crest: [176, 184, 196], speed: 0.25, amp: 0.28 },
};

let ditherLastFrame = 0;
let sweepStart = 0;

function triggerDitherSweep() {
  sweepStart = performance.now();
}

function renderDitherHeader(now) {
  const canvas = el.ditherCanvas;
  if (!canvas) return;
  const w = Math.max(60, el.dragHeader.clientWidth || 362);
  const h = 70;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);

  const st = DITHER_STATES[currentVerdict] || DITHER_STATES.unconfirmed;
  const { rgb, crest, speed, amp } = st;
  const t = now * 0.001;
  const cols = Math.ceil(w / 3);
  const rows = Math.ceil(h / 3);

  const sweepAge = sweepStart > 0 ? (now - sweepStart) / 480 : 2;
  const sweepActive = sweepAge >= 0 && sweepAge < 1;
  const sweepX = -0.15 + sweepAge * 1.3;

  const baseFill = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.52)`;
  const crestFill = `rgba(${crest[0]},${crest[1]},${crest[2]},0.78)`;

  let lastStyle = "";
  for (let gy = 0; gy < rows; gy++) {
    const ny = gy / rows;
    const bRow = BAYER4[gy & 3];
    const py = gy * 3;
    for (let gx = 0; gx < cols; gx++) {
      const nx = gx / cols;
      const w1 = Math.sin(nx * 8.5 - t * speed + ny * 3.0) * 0.5 + 0.5;
      const w2 = Math.cos(nx * 4.5 + ny * 5.8 - t * (speed * 0.68)) * 0.5 + 0.5;
      const badgeEnv = Math.exp(-Math.pow((nx - 0.09) / 0.24, 2)) * 0.65;
      const fieldEnv = (0.28 + 0.42 * nx) * (1.0 - ny * 0.55);
      let lum = (w1 * 0.6 + w2 * 0.4) * (badgeEnv + fieldEnv) * amp;

      let sweepBoost = 0;
      if (sweepActive) {
        const d = nx - sweepX + ny * 0.14;
        sweepBoost = Math.exp(-(d * d) / 0.018) * (1 - sweepAge * 0.35);
        lum = Math.min(1, lum + sweepBoost * 0.72);
      }

      const thr = (bRow[gx & 3] + 0.5) * 0.0625;
      if (lum > thr) {
        const style = lum > thr + 0.24 || sweepBoost > 0.42 ? crestFill : baseFill;
        if (style !== lastStyle) {
          ctx.fillStyle = style;
          lastStyle = style;
        }
        ctx.fillRect(gx * 3, py, 2, 2);
      }
    }
  }
}

// =========================================================
// ENGINE B: 3×3 ANIMATED PIXEL-MATRIX ROW INDICATORS (~6 FPS)
// =========================================================
const MATRIX_FRAMES = {
  live: [
    [0, 1, 0, 1, 2, 1, 0, 1, 0],
    [1, 2, 1, 2, 2, 2, 1, 2, 1],
    [0, 2, 0, 2, 1, 2, 0, 2, 0],
    [0, 0, 0, 0, 2, 0, 0, 0, 0],
  ],
  yes: [
    [0, 2, 0, 2, 1, 2, 0, 2, 0],
    [1, 2, 0, 2, 2, 1, 0, 1, 2],
    [0, 1, 2, 1, 2, 2, 2, 0, 1],
    [0, 2, 0, 1, 2, 1, 0, 2, 0],
  ],
  members_only: [
    [0, 1, 0, 1, 2, 1, 0, 1, 0],
    [1, 2, 1, 2, 1, 2, 1, 2, 1],
    [0, 2, 0, 2, 2, 2, 0, 2, 0],
    [0, 1, 0, 1, 1, 1, 0, 1, 0],
  ],
  pre_live: [
    [2, 1, 0, 1, 0, 0, 0, 0, 0],
    [0, 2, 1, 0, 0, 1, 0, 0, 0],
    [0, 0, 0, 0, 0, 2, 0, 1, 2],
    [0, 0, 0, 1, 0, 0, 2, 1, 0],
  ],
  unconfirmed: [
    [0, 0, 1, 0, 1, 0, 2, 0, 0],
    [0, 0, 1, 0, 2, 0, 1, 0, 0],
    [0, 0, 2, 0, 1, 0, 1, 0, 0],
    [0, 1, 0, 1, 0, 0, 0, 0, 2],
  ],
  dormant: [
    [0, 0, 0, 0, 1, 0, 0, 0, 0],
  ],
};

const statusCells = Array.from(el.matrixStatus.children);
const streamCells = Array.from(el.matrixStream.children);
let matrixStep = 0;
let matrixLastStep = 0;

function applyMatrixCells(cells, pattern) {
  for (let i = 0; i < 9; i++) {
    const lvl = String(pattern[i] || 0);
    if (cells[i].dataset.lvl !== lvl) {
      cells[i].dataset.lvl = lvl;
    }
  }
}

function stepPixelMatrices(force) {
  const statusActive = currentVerdict !== "no";
  const statusSet = statusActive ? (MATRIX_FRAMES[currentVerdict] || MATRIX_FRAMES.unconfirmed) : MATRIX_FRAMES.dormant;
  el.matrixStatus.classList.toggle("muted", !statusActive);
  applyMatrixCells(statusCells, statusSet[matrixStep % statusSet.length]);

  const streamActive =
    pipMode !== "hidden" ||
    currentVerdict === "live" ||
    currentVerdict === "pre_live" ||
    (currentVerdict === "yes" && !isReplayStream);
  const streamSet = streamActive ? (MATRIX_FRAMES[currentVerdict] || MATRIX_FRAMES.dormant) : MATRIX_FRAMES.dormant;
  el.matrixStream.classList.toggle("muted", !streamActive);
  applyMatrixCells(streamCells, streamSet[(matrixStep + 1) % streamSet.length]);

  if (!force) matrixStep = (matrixStep + 1) & 255;
}

function animationLoop(now) {
  if (!document.hidden && !isSwooping) {
    if (now - ditherLastFrame >= 50) {
      ditherLastFrame = now;
      renderDitherHeader(now);
    }
    if (now - matrixLastStep >= 165) {
      matrixLastStep = now;
      stepPixelMatrices(false);
    }
  }
  requestAnimationFrame(animationLoop);
}

// =========================================================
// STATUS & SHOWTIME RENDERING
// =========================================================
function updateDynamicClocks() {
  if (!latestStatus) return;
  const verdict = resolveVerdict(latestStatus);
  const cd = formatCountdown(latestStatus.scheduled_utc);
  const localTime = formatLocalShowTime(latestStatus.scheduled_utc, latestStatus.scheduled_label);

  el.checkedTime.textContent = `checked ${formatRelativeTime(latestStatus.checked_at_utc)}`;

  if (verdict === "live") {
    const watchers = latestStatus.watching_now ? formatCompactNumber(latestStatus.watching_now) : null;
    el.showTime.textContent = watchers ? `${watchers} watching` : "On Rumble";
  } else if (verdict === "pre_live") {
    if (localTime) {
      el.showTime.textContent = `Stream open · ${localTime}`;
    } else if (cd) {
      el.showTime.textContent = `Stream open · ${cd}`;
    } else {
      el.showTime.textContent = "Stream open";
    }
  } else if (verdict === "yes") {
    if (localTime && cd) {
      el.showTime.textContent = `${localTime} · ${cd}`;
    } else if (localTime) {
      el.showTime.textContent = localTime;
    } else {
      el.showTime.textContent = "Time TBD";
    }
  } else if (verdict === "members_only") {
    if (latestStatus.subline) {
      el.showTime.textContent = latestStatus.subline;
    } else if (localTime) {
      el.showTime.textContent = `${localTime} · AmericaFirst.plus`;
    } else {
      el.showTime.textContent = "AmericaFirst.plus (not on Rumble)";
    }
  } else if (verdict === "no") {
    el.showTime.textContent = "Off tonight";
  } else {
    el.showTime.textContent = "Time TBD";
  }
}

function renderStatus(status) {
  latestStatus = status;
  const verdict = resolveVerdict(status);
  const verdictChanged = verdict !== currentVerdict;
  currentVerdict = verdict;

  document.body.dataset.verdict = verdict;
  document.body.dataset.state = status.state || "standby";

  if (verdict === "live") {
    el.statusTitle.textContent = "Live now";
  } else if (verdict === "pre_live") {
    el.statusTitle.textContent = "Starting soon";
  } else if (verdict === "yes") {
    el.statusTitle.textContent = "Show tonight";
  } else if (verdict === "members_only") {
    el.statusTitle.textContent = status.headline || "Subscribers-only stream";
  } else if (verdict === "no") {
    el.statusTitle.textContent = "No show tonight";
  } else {
    el.statusTitle.textContent = "Checking if there's a show tonight";
  }

  const isLiveOrPreLive = verdict === "live" || verdict === "pre_live";
  const isReplay =
    !isLiveOrPreLive &&
    (status.stream_is_replay === true ||
      (status.stream_is_replay === undefined && !status.is_live_stream && !!status.stream_title));
  isReplayStream = isReplay;

  el.streamPillText.textContent = "Stream";
  el.streamPill.classList.toggle(
    "lit",
    pipMode !== "hidden" || verdict === "live" || verdict === "pre_live" || (verdict === "yes" && !isReplay)
  );

  let previewText = "No stream yet";
  if (verdict === "live") {
    previewText = "Live on Rumble";
    currentAgeLabel = "Live";
  } else if (verdict === "pre_live") {
    previewText = "Stream open · starting soon";
    currentAgeLabel = "Soon";
  } else if (isReplay) {
    const rawAgeLabel = (status.stream_age_label || "").trim();
    const fallbackRel = status.stream_uploaded_utc ? formatRelativeTime(status.stream_uploaded_utc) : "";
    const shortAge = rawAgeLabel
      ? rawAgeLabel.replace(/^replay\s*[·\-–—]\s*/i, "").trim()
      : fallbackRel;

    if (shortAge && shortAge.toLowerCase() === "yesterday") {
      previewText = "Replay from yesterday";
    } else if (shortAge && shortAge.toLowerCase() !== "replay") {
      previewText = `Replay from ${shortAge.toLowerCase()}`;
    } else {
      previewText = "Latest replay";
    }
    currentAgeLabel = shortAge || "Replay";
  } else {
    previewText = status.embed_url ? "Latest replay" : "No stream yet";
    currentAgeLabel = status.embed_url ? "Replay" : "Rumble";
  }

  normalStreamPreviewText = previewText;
  el.streamPreview.textContent =
    pipMode === "detached"
      ? pipMagDocked
        ? "PiP docked · Click to merge"
        : "Playing in PiP · Click to dock back"
      : previewText;

  el.intelPillText.textContent = "Status";
  el.intelPill.classList.toggle("lit", verdict !== "unconfirmed" && verdict !== "no");

  if (verdict === "live") {
    el.verdictReason.textContent = status.stream_title || "Live on Rumble";
  } else {
    el.verdictReason.textContent =
      status.verdict_reason || status.subline || "No posts about tonight's show yet";
  }

  updateDynamicClocks();
  if (status.live_announcement_key) {
    if (!highlightedLiveAnnouncement || highlightedLiveAnnouncement.key !== status.live_announcement_key) {
      highlightedLiveAnnouncement = {
        key: status.live_announcement_key,
        source: status.live_announcement_source || null,
        author: status.live_announcement_author || null,
        text: status.live_announcement_text || null,
        url: status.live_announcement_url || null,
        timestamp_utc: status.live_announcement_timestamp_utc || null,
      };
    }
  } else {
    highlightedLiveAnnouncement = null;
  }
  renderPosts(status.latest_posts || []);
  stepPixelMatrices(true);

  if (verdictChanged) {
    triggerDitherSweep();
  }
}

function matchesLiveAnnouncement(post, ann) {
  if (!post || !ann) return false;
  if (ann.url && post.url && post.url === ann.url) return true;
  const pSrc = (post.source || "").toLowerCase();
  const aSrc = (ann.source || "").toLowerCase();
  if (ann.timestamp_utc && post.timestamp_utc && post.timestamp_utc === ann.timestamp_utc && (!aSrc || pSrc === aSrc)) {
    return true;
  }
  const pTxt = (post.text || "").trim();
  const aTxt = (ann.text || "").trim();
  return !!(aTxt && pTxt && pTxt === aTxt && (!aSrc || pSrc === aSrc));
}

function isOfficialTonightLivePost(post, ann) {
  if (!post || !ann) return false;
  const src = (post.source || "").toLowerCase();
  const author = (post.author || "").trim().toLowerCase();
  const isOfficial = src === "telegram" || (src === "x" && (author === "@nickjfuentes" || author === "nickjfuentes"));
  if (!isOfficial) return false;
  if (post.signal !== "live_now" && post.intent !== "live_now") return false;
  const postMs = Date.parse(post.timestamp_utc || "");
  if (!Number.isFinite(postMs)) return false;
  const refMs = ann.timestamp_utc ? Date.parse(ann.timestamp_utc) : Date.now();
  if (!Number.isFinite(refMs)) return false;
  return Math.abs(postMs - refMs) <= 3 * 60 * 60 * 1000;
}

function renderPosts(posts) {
  const sourceList = Array.isArray(posts) ? posts.slice() : [];
  let list = sourceList;
  let highlightedCount = 0;

  if (highlightedLiveAnnouncement) {
    const primary = [];
    const crossPosts = [];
    const rest = [];

    for (const p of sourceList) {
      if (!primary.length && matchesLiveAnnouncement(p, highlightedLiveAnnouncement)) {
        primary.push(p);
      } else if (isOfficialTonightLivePost(p, highlightedLiveAnnouncement)) {
        crossPosts.push(p);
      } else {
        rest.push(p);
      }
    }

    if (!primary.length && highlightedLiveAnnouncement.text) {
      primary.push({
        source: highlightedLiveAnnouncement.source || "x",
        author: highlightedLiveAnnouncement.author || "@NickJFuentes",
        text: highlightedLiveAnnouncement.text,
        url: highlightedLiveAnnouncement.url || null,
        timestamp_utc: highlightedLiveAnnouncement.timestamp_utc || new Date().toISOString(),
        signal: "live_now",
      });
    }

    highlightedCount = primary.length + crossPosts.length;
    list = [...primary, ...crossPosts, ...rest];
  }

  if (!list.length) {
    el.postsList.innerHTML = `<div class="post-card"><div class="post-body">No posts yet.</div></div>`;
    return;
  }

  el.postsList.innerHTML = "";
  list.forEach((p, idx) => {
    const isHighlighted = idx < highlightedCount;
    const card = document.createElement("div");
    card.className = `post-card${p.url ? " clickable" : ""}${isHighlighted ? " live-alert-highlight" : ""}`;
    if (p.url) {
      card.title = `Open ${p.author || p.source || "post"} ↗`;
      card.addEventListener("click", () => {
        invoke("open_external", { url: p.url });
      });
    }

    const srcKey = (p.source || "telegram").toLowerCase();
    const authorLabel =
      p.author || (srcKey === "x" ? "@isNickDoingAShow" : srcKey === "rumble" ? "Rumble" : "Telegram");

    const tagLabel = isHighlighted
      ? "JUST POSTED LIVE"
      : p.signal === "live_now"
      ? "Live"
      : p.signal === "members_only"
      ? "Members Only"
      : p.signal === "scheduled"
      ? p.parsed_time_label || "Tonight"
      : p.signal === "no_show"
      ? "No Show"
      : "Update";

    const head = document.createElement("div");
    head.className = "post-head";

    const srcWrap = document.createElement("div");
    srcWrap.className = "post-source-wrap";

    const srcChip = document.createElement("span");
    srcChip.className = `src-chip ${srcKey}`;
    srcChip.textContent = authorLabel;

    const timeSpan = document.createElement("span");
    timeSpan.textContent = formatRelativeTime(p.timestamp_utc);

    srcWrap.appendChild(srcChip);
    srcWrap.appendChild(timeSpan);

    const tagSpan = document.createElement("span");
    tagSpan.className = `post-tag ${isHighlighted ? "live_alert" : p.signal || "general"}`;
    tagSpan.textContent = tagLabel;

    head.appendChild(srcWrap);
    head.appendChild(tagSpan);

    const body = document.createElement("div");
    body.className = "post-body";
    body.textContent = p.text || "";

    card.appendChild(head);
    card.appendChild(body);
    el.postsList.appendChild(card);
  });
}

// =========================================================
// UNIFIED PERSISTENT PLAYER WINDOW BRIDGE & 01 STATUS DRAWER
// =========================================================
function isUpdateBannerVisible() {
  return !!(availableUpdate && availableUpdate.has_update && !updateBannerDismissed);
}

function computeTargetDimensions() {
  const extraH = isUpdateBannerVisible() ? UPDATE_BANNER_HEIGHT : 0;
  const baseH = intelOpen ? 468 : 162;
  let width = 364;
  if (pipMode === "docked" && !pipMicro) {
    if (pipPlayerSize === "large") width = 720;
    else if (pipPlayerSize === "medium") width = 520;
  }
  return { width, height: baseH + extraH };
}

function resetRootScroll() {
  if (el.widget.scrollTop !== 0) el.widget.scrollTop = 0;
  if (document.documentElement.scrollTop !== 0) document.documentElement.scrollTop = 0;
  if (document.body.scrollTop !== 0) document.body.scrollTop = 0;
}

function reconcileDomState() {
  document.body.dataset.mode = intelOpen ? "intel" : "compact";
  el.panelIntel.classList.toggle("hidden", !intelOpen);
  el.trayIntel.classList.toggle("open", intelOpen);
  el.btnIntelChevron.setAttribute("aria-expanded", String(intelOpen));
  resetRootScroll();
}

async function applyIntelDrawerState() {
  const seq = ++layoutSeq;
  reconcileDomState();
  triggerDitherSweep();

  const { width, height } = computeTargetDimensions();
  refreshIdleFade();
  try {
    await invoke("set_widget_size", { width, height, animate: true });
    if (pipMode === "docked") {
      invoke("sync_docked_player", { animate: true }).catch(() => {});
    }
  } finally {
    if (seq === layoutSeq) {
      reconcileDomState();
    }
  }
}

el.widget.addEventListener("scroll", resetRootScroll, { passive: true });
window.addEventListener("scroll", resetRootScroll, { passive: true });

function openStreamDocked() {
  triggerDitherSweep();
  return invoke("open_stream_docked", {
    embedUrl: latestStatus?.embed_url || "",
    streamUrl: latestStatus?.stream_url || null,
    title: latestStatus?.stream_title || null,
    isReplay: isReplayStream,
    ageLabel: currentAgeLabel,
    muted: pipMuted,
  })
    .then((state) => {
      if (state) handlePipState(state);
      return state;
    })
    .catch(() => null);
}

function handlePipState(payload) {
  if (!payload || typeof payload !== "object") return;
  const nextMode =
    payload.mode === "docked" || payload.mode === "detached" || payload.mode === "hidden"
      ? payload.mode
      : payload.open
      ? "detached"
      : "hidden";

  pipMode = nextMode;
  if (typeof payload.muted === "boolean") {
    pipMuted = payload.muted;
  }
  if (payload.player_size === "normal" || payload.player_size === "medium" || payload.player_size === "large") {
    pipPlayerSize = payload.player_size;
  }
  if (typeof payload.micro === "boolean") {
    pipMicro = payload.micro;
  }

  const isDocked = pipMode === "docked";
  const isDetached = pipMode === "detached";
  pipDockedSide = isDocked ? (payload.docked_side === "above" ? "above" : "below") : "none";
  pipMagDocked = isDetached && !!payload.mag_docked;
  document.body.dataset.dockedStream = pipDockedSide;

  el.trayStream.classList.toggle("open", isDocked);
  el.trayStream.classList.toggle("pip-active", isDetached);
  el.btnStreamChevron.setAttribute("aria-expanded", String(isDocked));
  el.streamPill.classList.toggle(
    "lit",
    pipMode !== "hidden" ||
      currentVerdict === "live" ||
      currentVerdict === "pre_live" ||
      (currentVerdict === "yes" && !isReplayStream)
  );
  el.streamPreview.textContent = isDetached
    ? pipMagDocked
      ? "PiP docked · Click to merge"
      : "Playing in PiP · Click to dock back"
    : normalStreamPreviewText;
  el.streamMid.title = isDetached
    ? pipMagDocked
      ? "PiP magnetically docked — click to merge into widget"
      : "Playing in PiP — click to dock back"
    : isDocked
    ? "Click to hide stream player"
    : "Click to open stream player";
  el.btnStreamChevron.title = isDetached
    ? pipMagDocked
      ? "Merge PiP back into widget"
      : "Dock stream back into widget"
    : isDocked
    ? "Hide Stream Player"
    : "Open Stream Player";

  stepPixelMatrices(true);
  refreshIdleFade();
}

function toggleStreamRow() {
  if (pipMode === "hidden") {
    openStreamDocked();
  } else if (pipMode === "docked") {
    triggerDitherSweep();
    invoke("hide_stream_player").catch(() => {});
  } else {
    triggerDitherSweep();
    invoke("set_player_mode", { mode: "docked" })
      .then((state) => {
        if (state) handlePipState(state);
      })
      .catch(() => {});
  }
}

function toggleIntelDrawer() {
  intelOpen = !intelOpen;
  applyIntelDrawerState();
}

// =========================================================
// IDLE FADE & NATIVE GLASS OPACITY SYNC
// =========================================================
function setEffectiveOpacity(targetOpacity, faded) {
  el.widget.classList.toggle("idle-faded", faded);
  if (Math.abs(currentOpacity - targetOpacity) > 0.005) {
    currentOpacity = targetOpacity;
    invoke("set_window_opacity", { opacity: targetOpacity }).catch(() => {});
  }
}

function refreshIdleFade() {
  clearTimeout(idleTimer);
  if (isSwooping) return;
  const anyPanelOpen = intelOpen || settingsPopupOpen || pipMode === "docked";
  const allowFade = appConfig?.fade_when_idle && !anyPanelOpen && !isHovered && !isPhysicsDragging;
  if (allowFade) {
    idleTimer = setTimeout(() => {
      const stillCompact = !intelOpen && !settingsPopupOpen && pipMode !== "docked";
      if (!isHovered && !isSwooping && !isPhysicsDragging && stillCompact && appConfig?.fade_when_idle) {
        setEffectiveOpacity(0.84, true);
      }
    }, 2200);
  } else {
    setEffectiveOpacity(1.0, false);
  }
}

function applyConfigToUi(cfg) {
  appConfig = cfg;
  refreshIdleFade();
}

// =========================================================
// FLUID PHYSICS DRAG (RUST CURSOR LOOP)
// =========================================================
document.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  const dragSurface = e.target.closest("[data-drag-surface]");
  if (!dragSurface) return;
  if (e.target.closest("button, input, a, .glass-bar, .drawer")) return;

  if (platformCaps.isWayland || !platformCaps.supportsCustomDrag) {
    clearTimeout(idleTimer);
    setEffectiveOpacity(1.0, false);
    appWindow.startDragging().catch(() => {});
    return;
  }

  isPhysicsDragging = true;
  clearTimeout(idleTimer);
  setEffectiveOpacity(1.0, false);

  invoke("begin_physics_drag").catch(() => {
    isPhysicsDragging = false;
    appWindow.startDragging().then(() => {
      setTimeout(() => invoke("finish_drag").catch(() => {}), 180);
    });
  });
});

function releasePhysicsDrag() {
  if (!isPhysicsDragging) return;
  isPhysicsDragging = false;
  invoke("end_physics_drag").catch(() => {});
  refreshIdleFade();
}

window.addEventListener("mouseup", releasePhysicsDrag);
window.addEventListener("blur", releasePhysicsDrag);

el.widget.addEventListener("mouseenter", () => {
  isHovered = true;
  clearTimeout(idleTimer);
  if (!isSwooping) setEffectiveOpacity(1.0, false);
});
el.widget.addEventListener("mouseleave", () => {
  isHovered = false;
  refreshIdleFade();
});

// =========================================================
// BUTTON & TWIRLDOWN WIRING
// =========================================================
el.streamPill.addEventListener("click", toggleStreamRow);
el.streamMid.addEventListener("click", toggleStreamRow);
el.btnStreamChevron.addEventListener("click", toggleStreamRow);

el.intelPill.addEventListener("click", toggleIntelDrawer);
el.intelMid.addEventListener("click", toggleIntelDrawer);
el.btnIntelChevron.addEventListener("click", toggleIntelDrawer);

el.btnSettings.addEventListener("click", () => {
  invoke("toggle_settings_popup");
});

document.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  invoke("toggle_settings_popup");
});

el.btnMin.addEventListener("click", () => {
  invoke("minimize_to_tray");
});

// =========================================================
// CIRCA-STYLE TOP OTA UPDATE BAR & HEADER INDICATOR
// =========================================================
function syncUpdateBannerUi(resizeIfChanged = true) {
  const wasVisible = !el.updateBanner.classList.contains("hidden");
  const hasUpd = !!(availableUpdate && availableUpdate.has_update);
  const showBanner = hasUpd && !updateBannerDismissed;
  const showHeaderBtn = hasUpd && updateBannerDismissed && !updateInstallBusy;
  const ver = availableUpdate?.latest_version || "";

  el.updateBanner.classList.toggle("hidden", !showBanner);
  el.btnHeaderUpdate.classList.toggle("hidden", !showHeaderBtn);
  document.body.dataset.updateBanner = String(showBanner);

  if (ver) {
    el.btnHeaderUpdate.title = `Update available: AF v${ver}`;
    if (!updateInstallBusy && !updateFailed) {
      el.updateBannerText.textContent = `AF v${ver} available`;
      el.btnUpdateInstall.textContent = "Update";
      el.btnUpdateInstall.disabled = false;
    }
  }
  el.btnUpdateDismiss.classList.toggle("hidden", updateInstallBusy);

  if (resizeIfChanged && wasVisible !== showBanner) {
    const { width, height } = computeTargetDimensions();
    refreshIdleFade();
    invoke("set_widget_size", { width, height, animate: true })
      .then(() => {
        if (pipMode === "docked") {
          invoke("sync_docked_player", { animate: true }).catch(() => {});
        }
      })
      .catch(() => {});
  }
}

function handleUpdateAvailable(res, animateResize = true) {
  if (!res || !res.has_update) {
    if (!updateInstallBusy) {
      availableUpdate = null;
      updateFailed = false;
      syncUpdateBannerUi(animateResize);
    }
    return;
  }
  const isNewVer = !availableUpdate || availableUpdate.latest_version !== res.latest_version;
  availableUpdate = res;
  if (isNewVer) {
    updateBannerDismissed = false;
    updateFailed = false;
  }
  syncUpdateBannerUi(animateResize);
  if (isNewVer) triggerDitherSweep();
}

function handleUpdateProgress(payload) {
  const p = payload || {};
  const phase = (p.phase || "").toLowerCase();
  const ver = p.version || availableUpdate?.latest_version || "";
  if (ver && !availableUpdate) {
    availableUpdate = { has_update: true, latest_version: ver };
  }
  updateBannerDismissed = false;

  if (phase === "downloading" || phase === "verifying" || phase === "installing") {
    updateInstallBusy = true;
    updateFailed = false;
    el.updateBannerText.textContent = p.message || `Updating to v${ver}…`;
    el.btnUpdateInstall.textContent = "Updating…";
    el.btnUpdateInstall.disabled = true;
  } else if (phase === "error") {
    updateInstallBusy = false;
    updateFailed = true;
    el.updateBannerText.textContent = p.message || "Update failed — retry";
    el.btnUpdateInstall.textContent = "Retry";
    el.btnUpdateInstall.disabled = false;
  }
  syncUpdateBannerUi(true);
}

async function triggerUpdateInstall() {
  if (updateInstallBusy || !availableUpdate?.has_update) return;
  const ver = availableUpdate.latest_version || "";
  updateInstallBusy = true;
  updateFailed = false;
  updateBannerDismissed = false;
  el.updateBannerText.textContent = ver ? `Downloading v${ver}…` : "Downloading update…";
  el.btnUpdateInstall.textContent = "Updating…";
  el.btnUpdateInstall.disabled = true;
  syncUpdateBannerUi(true);
  try {
    await invoke("install_update");
  } catch (_) {
    updateInstallBusy = false;
    updateFailed = true;
    el.updateBannerText.textContent = "Update failed — retry";
    el.btnUpdateInstall.textContent = "Retry";
    el.btnUpdateInstall.disabled = false;
    syncUpdateBannerUi(true);
  }
}

el.btnUpdateInstall.addEventListener("click", triggerUpdateInstall);
el.btnUpdateDismiss.addEventListener("click", () => {
  if (updateInstallBusy) return;
  updateBannerDismissed = true;
  syncUpdateBannerUi(true);
});
el.btnHeaderUpdate.addEventListener("click", () => {
  updateBannerDismissed = false;
  syncUpdateBannerUi(true);
  triggerDitherSweep();
});

// =========================================================
// TAURI BACKEND EVENTS
// =========================================================
listen("status-update", (e) => renderStatus(e.payload));
listen("config-update", (e) => applyConfigToUi(e.payload));
listen("pip-state", (e) => handlePipState(e.payload));
listen("update-available", (e) => handleUpdateAvailable(e.payload, true));
listen("update-progress", (e) => handleUpdateProgress(e.payload));
listen("settings-visibility", (e) => {
  settingsPopupOpen = !!e.payload;
  el.btnSettings.classList.toggle("active", settingsPopupOpen);
  refreshIdleFade();
});

listen("open-player", () => {
  if (pipMode === "hidden") {
    openStreamDocked();
  } else if (pipMode === "detached") {
    invoke("set_player_mode", { mode: "docked" })
      .then((state) => {
        if (state) handlePipState(state);
      })
      .catch(() => {});
  }
});

listen("auto-launch-live", async (e) => {
  highlightedLiveAnnouncement = e.payload || null;

  clearTimeout(idleTimer);
  isSwooping = false;
  el.widget.classList.remove("swooping");
  el.widget.style.opacity = "";
  el.widget.style.transform = "";
  setEffectiveOpacity(1.0, false);

  // Keep 01 Status feed closed on auto-open; silently hydrate highlight if the user opens 01 Status later.
  if (!latestStatus?.embed_url) {
    const fresh = await invoke("get_status").catch(() => null);
    if (fresh) renderStatus(fresh);
  } else {
    renderPosts(latestStatus?.latest_posts || []);
  }

  // Open/refresh the docked stream and autoplay immediately; leave floating Detached PiP uninterrupted.
  if (pipMode === "hidden" || pipMode === "docked") {
    await openStreamDocked();
  }
});

listen("window-swoop", (e) => {
  const payload = e.payload || {};
  const phase = payload.phase || "idle";
  if (phase === "minimize" || phase === "restore") {
    isSwooping = true;
    clearTimeout(idleTimer);
    el.widget.classList.add("swooping");
    const op = typeof payload.opacity === "number" ? payload.opacity : 1;
    const sc = typeof payload.scale === "number" ? payload.scale : 1;
    el.widget.style.opacity = String(op);
    el.widget.style.transform = `scale(${sc})`;
  } else {
    isSwooping = false;
    el.widget.classList.remove("swooping");
    el.widget.style.opacity = "";
    el.widget.style.transform = "";
    refreshIdleFade();
  }
});

// =========================================================
// BOOTSTRAP
// =========================================================
async function init() {
  stepPixelMatrices(true);
  renderDitherHeader(performance.now());
  requestAnimationFrame(animationLoop);

  const [cfg, status, upd, pipState, caps] = await Promise.all([
    invoke("get_config"),
    invoke("get_status"),
    invoke("get_update_status").catch(() => null),
    invoke("get_pip_state").catch(() => null),
    invoke("get_platform_capabilities").catch(() => null),
  ]);

  if (caps && typeof caps === "object") {
    platformCaps = { ...platformCaps, ...caps };
    const isLinux = (platformCaps.os || "").toLowerCase() === "linux";
    document.body.classList.toggle("platform-linux", isLinux);
    document.body.classList.toggle("linux-wayland", isLinux && !!platformCaps.isWayland);
  }

  applyConfigToUi(cfg);
  if (status) {
    renderStatus(status);
  }
  if (pipState) {
    handlePipState(pipState);
  }
  if (upd && upd.has_update) {
    handleUpdateAvailable(upd, true);
  }

  setInterval(updateDynamicClocks, 15000);
}

init();
