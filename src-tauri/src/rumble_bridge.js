(() => {
  try {
    if (window === window.top) return;
    const host = (location && location.hostname || "").toLowerCase();
    const proto = (location && location.protocol || "").toLowerCase();
    if (proto === "tauri:" || host === "tauri.localhost" || host === "localhost" || host === "127.0.0.1") {
      return;
    }
    if (window.__afRumbleBridgeInstalled) return;
    window.__afRumbleBridgeInstalled = true;

    const isRumbleHost = host.endsWith("rumble.com");
    let wasPlayingBeforePause = false;
    let userMuted = false;
    let autoplayDesired = false;
    let autoplayDeadline = 0;
    let userPausedManually = false;
    let lastTrustedInteractionAt = 0;
    let lastAutoplayClickAt = 0;
    let lastAutoplayPlayAt = 0;
    const playbackHookedVideos = new WeakSet();

    if (isRumbleHost) {
      const markTrustedInteraction = (ev) => {
        if (ev && ev.isTrusted) {
          lastTrustedInteractionAt = Date.now();
        }
      };
      window.addEventListener("pointerdown", markTrustedInteraction, true);
      window.addEventListener("mousedown", markTrustedInteraction, true);
      window.addEventListener("click", markTrustedInteraction, true);
      window.addEventListener("keydown", markTrustedInteraction, true);
    }

    // Cross-platform fetch/XHR ad-request guard (protects macOS WKWebView + adds defense-in-depth on Windows)
    function isAdRequestUrl(rawUrl) {
      if (!rawUrl || typeof rawUrl !== "string") return false;
      const u = rawUrl.toLowerCase();
      if (u.includes("ipc.localhost") || u.includes("tauri.localhost") || u.includes(".1a-1791.com")) {
        return false;
      }
      if (u.includes("/rac/creatives/")) return true;
      if (u.includes(".rumble.cloud")) return false;
      if (u.includes("rumble.com/embed/") && !u.includes("/ads") && !u.includes("vmap") && !u.includes("vast")) {
        return false;
      }
      const pathPart = u.split("?")[0];
      if (pathPart.endsWith(".m3u8") || pathPart.endsWith(".ts") || pathPart.endsWith(".m4s")) {
        return false;
      }
      return (
        u.includes("ads.rmbl.ws") ||
        u.includes("doubleclick.net") ||
        u.includes("imasdk.googleapis.com") ||
        u.includes("googlesyndication.com") ||
        u.includes("2mdn.net") ||
        u.includes("rumble.com/ads") ||
        u.includes("adservice.google") ||
        u.includes("doubleverify.com") ||
        u.includes("revcontent.com") ||
        u.includes("taboola.com") ||
        u.includes("outbrain.com") ||
        u.includes("adnxs.com") ||
        u.includes("pubmatic.com") ||
        u.includes("rubiconproject.com") ||
        u.includes("openx.net") ||
        u.includes("criteo.com") ||
        u.includes("amazon-adsystem.com") ||
        u.includes("moatads.com") ||
        u.includes("adsafeprotected.com") ||
        u.includes("vmap") ||
        u.includes("vast")
      );
    }

    if (typeof window.fetch === "function") {
      const origFetch = window.fetch.bind(window);
      window.fetch = function(input, init) {
        try {
          const url = typeof input === "string" ? input : (input && input.url) || "";
          if (isAdRequestUrl(url)) {
            return Promise.resolve(new Response(null, { status: 204, statusText: "No Content" }));
          }
        } catch (_) {}
        return origFetch(input, init);
      };
    }

    if (typeof XMLHttpRequest === "function" && XMLHttpRequest.prototype) {
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function(method, url) {
        try {
          this.__afBlockedAd = isAdRequestUrl(String(url || ""));
        } catch (_) {
          this.__afBlockedAd = false;
        }
        return origOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function() {
        if (this.__afBlockedAd) {
          try {
            Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
            Object.defineProperty(this, "status", { configurable: true, value: 204 });
            Object.defineProperty(this, "responseText", { configurable: true, value: "" });
            Object.defineProperty(this, "response", { configurable: true, value: "" });
            setTimeout(() => {
              try {
                if (typeof this.onreadystatechange === "function") this.onreadystatechange();
                this.dispatchEvent(new Event("readystatechange"));
                if (typeof this.onload === "function") this.onload();
                this.dispatchEvent(new Event("load"));
                if (typeof this.onloadend === "function") this.onloadend();
                this.dispatchEvent(new Event("loadend"));
              } catch (_) {}
            }, 0);
          } catch (_) {}
          return;
        }
        return origSend.apply(this, arguments);
      };
    }

    // Continuous multi-ad engine state (handles 1, 2, 3+ video ads & post-video overlays without permamute)
    const MUTE_COOLDOWN_MS = 1600;
    const CLICK_RETRY_COOLDOWN_MS = 1200;
    const MUTE_HEARTBEAT_MS = 750;
    const clickedAt = new WeakMap();
    let adMutedActive = false;
    let lastAdSeenAt = 0;
    let lastMuteHeartbeatAt = 0;

    const AD_CONTAINER_SEL = [
      ".ima-ad-container",
      ".videoAdUi",
      '[class*="rumbles-ad" i]',
      '[class*="rac-ad" i]',
      '[class*="ad-overlay" i]',
      '[class*="ad-wrapper" i]',
      '[class*="ad-container" i]',
      '[class*="ad_container" i]',
      '[class*="video-ad" i]',
      '[class*="ad-badge" i]',
      '[class*="ad-countdown" i]',
      '[class*="ad-banner" i]',
      '[id*="ima_ad" i]',
      "[data-ad]",
      "[data-ad-slot]",
    ].join(", ");

    const PLAYER_CONTROL_GUARD_RE =
      /\b(play|pause|mute|unmute|volume|fullscreen|full\s*screen|settings|quality|speed|playback|theater|theatre|caption|subtitle|rewind|forward|seek|chapter|share|embed|pip|picture|10\s*s|15\s*s|30\s*s|back|next\s*video|previous)\b/i;

    const COUNTDOWN_RE =
      /\b(in\s*\d+|\d+\s*s(ec(ond)?s?)?\b|wait\s*\d+|after\s*\d+)|:\s*\d+\s*$/i;

    function walkRoots(root, out) {
      if (!root) return;
      out.push(root);
      let all;
      try {
        all = root.querySelectorAll("*");
      } catch (_) {
        return;
      }
      for (const el of all) {
        if (el && el.shadowRoot) {
          walkRoots(el.shadowRoot, out);
        }
      }
    }

    function queryAllDeep(selector) {
      const roots = [];
      walkRoots(document, roots);
      const results = [];
      for (const r of roots) {
        try {
          const found = r.querySelectorAll(selector);
          for (const el of found) results.push(el);
        } catch (_) {}
      }
      return results;
    }

    function getMedia() {
      return queryAllDeep("video, audio");
    }

    function getVideos() {
      return queryAllDeep("video");
    }

    function primaryVideo() {
      const vids = getVideos();
      return vids.find((v) => !v.paused && v.readyState >= 2) || vids[0] || null;
    }

    function postTop(payload) {
      try { window.top.postMessage(payload, "*"); } catch (_) {}
    }

    function isMainCandidateVideo(v) {
      if (!v) return false;
      const src = (v.currentSrc || v.src || "").toLowerCase();
      if (isAdMediaUrl(src)) return false;
      if (src.startsWith("blob:")) return true;
      return isElementVisible(v);
    }

    function hookMainVideoPlayback(v) {
      if (!v || !isRumbleHost || playbackHookedVideos.has(v)) return;
      playbackHookedVideos.add(v);
      v.addEventListener("playing", () => {
        if (!isMainCandidateVideo(v)) return;
        userPausedManually = false;
        autoplayDesired = false;
        postTop({ afEvent: "playback-started" });
        syncRumbleVolumeUi(true);
      });
      v.addEventListener("pause", () => {
        if (!isMainCandidateVideo(v)) return;
        if (!adMutedActive && Date.now() - lastTrustedInteractionAt <= 1500) {
          userPausedManually = true;
          autoplayDesired = false;
        }
      });
    }

    function findRumbleBigPlayButton() {
      if (!isRumbleHost) return null;
      const selectors = [
        ".bigPlayUIInner",
        ".bigPlayUI",
        'button[aria-label="Play"]',
        '[role="button"][aria-label="Play"]',
      ];
      for (const sel of selectors) {
        const nodes = queryAllDeep(sel);
        for (const el of nodes) {
          if (isInsideAdContainer(el)) continue;
          if (!isElementVisible(el)) continue;
          const st = getComputedStyle(el);
          if (st && st.pointerEvents === "none") continue;
          return el;
        }
      }
      return null;
    }

    function attemptRumbleAutoplay(now) {
      if (!isRumbleHost || userPausedManually || adMutedActive) return;
      const ts = typeof now === "number" ? now : Date.now();
      const mainVid = getMainContentVideo();
      if (mainVid) hookMainVideoPlayback(mainVid);

      if (
        mainVid &&
        isMainCandidateVideo(mainVid) &&
        !mainVid.paused &&
        !mainVid.ended &&
        (mainVid.readyState >= 2 || mainVid.currentTime > 0)
      ) {
        autoplayDesired = false;
        postTop({ afEvent: "playback-started" });
        syncRumbleVolumeUi(true);
        return;
      }

      // 1. Click Rumble's pre-playback poster overlay (.bigPlayUIInner / .bigPlayUI) so ui.r2.js
      //    initializes HLS & starts playback cleanly (Rumble hardcodes autoplay:0 in embed JSON).
      const bigPlay = findRumbleBigPlayButton();
      if (bigPlay) {
        if (ts - lastAutoplayClickAt >= 900) {
          lastAutoplayClickAt = ts;
          realClick(bigPlay);
        }
        return;
      }

      // 2. Main <video> already mounted & paused (e.g. re-open from hidden or post-ad teardown).
      if (mainVid && isMainCandidateVideo(mainVid) && mainVid.paused && !mainVid.ended) {
        if (ts - lastAutoplayPlayAt < 700) return;
        lastAutoplayPlayAt = ts;
        try { mainVid.muted = !!(userMuted || adMutedActive); } catch (_) {}
        try {
          const p = mainVid.play();
          if (p && typeof p.catch === "function") {
            p.catch((err) => {
              const msg = String((err && err.name) || err || "");
              if (!mainVid.muted && /notallowed|gesture|autoplay/i.test(msg)) {
                try {
                  mainVid.muted = true;
                  const p2 = mainVid.play();
                  if (p2 && typeof p2.catch === "function") p2.catch(() => {});
                  syncRumbleVolumeUi(true);
                } catch (_) {}
              }
            });
          }
        } catch (_) {}
      }
    }

    // Pause / Resume / Mute bridge for main widget
    window.addEventListener("message", (e) => {
      const data = e && e.data;
      if (!data || typeof data !== "object") return;
      if (data.afCmd === "pause" && isRumbleHost) {
        autoplayDesired = false;
        const vids = getVideos();
        wasPlayingBeforePause = vids.some((v) => !v.paused && !v.ended);
        for (const v of vids) {
          try { v.pause(); } catch (_) {}
        }
      } else if (data.afCmd === "play" && isRumbleHost) {
        userPausedManually = false;
        autoplayDesired = true;
        autoplayDeadline = Date.now() + 15000;
        attemptRumbleAutoplay(Date.now());
      } else if (data.afCmd === "mute") {
        userMuted = !!data.muted;
        if (!userMuted) {
          adMutedActive = false;
        }
        for (const m of getMedia()) {
          if (userMuted) {
            try { m.muted = true; } catch (_) {}
          } else if (!isAdMediaUrl(m.currentSrc || m.src || "") && (!m.paused || isElementVisible(m))) {
            try { m.muted = false; } catch (_) {}
          }
        }
        syncRumbleVolumeUi(true);
      }
    });

    // Sync Rumble's in-stream vertical volume bar & speaker icon with actual <video> audio state.
    // Rumble's ui.r2.js has no native <video> volumechange listener, so if the player renders/autoplays
    // while muted (or after ad-mute / bridge unmute), its vertical fill bar stays stuck at 0% (and icon
    // stuck on sound_off) even while audio plays at 100%.
    let cachedVolCtrl = null;
    let lastSyncedVolKey = "";
    const volHookedVideos = new WeakSet();

    function getMainContentVideo() {
      const vids = getVideos();
      return (
        vids.find((v) => !isAdMediaUrl(v.currentSrc || v.src || "") && !v.paused && isElementVisible(v)) ||
        vids.find((v) => !isAdMediaUrl(v.currentSrc || v.src || "") && (v.currentSrc || v.src || "").startsWith("blob:")) ||
        vids.find((v) => !isAdMediaUrl(v.currentSrc || v.src || "") && isElementVisible(v)) ||
        null
      );
    }

    function findRumbleVolumeControls() {
      if (cachedVolCtrl && cachedVolCtrl.fill && cachedVolCtrl.fill.isConnected) {
        return cachedVolCtrl;
      }
      cachedVolCtrl = null;
      const divs = queryAllDeep("div");
      for (const fill of divs) {
        const s = fill.style;
        const p = fill.parentElement && fill.parentElement.style;
        if (
          s && p &&
          s.borderRadius === "5px" &&
          s.width === "100%" &&
          s.position === "absolute" &&
          s.bottom === "0px" &&
          p.position === "relative" &&
          p.cursor === "pointer"
        ) {
          const overlay = fill.parentElement.parentElement;
          const soundBtn = overlay && overlay.parentElement;
          if (!soundBtn) continue;
          const svgs = soundBtn.querySelectorAll("svg");
          let iconOn = null;
          let iconOff = null;
          for (const svg of svgs) {
            const html = svg.innerHTML || "";
            if (!html.includes("M12 1c-1.3 0-1.6.7")) continue;
            if (html.includes("zm7.7")) {
              iconOn = svg.parentElement;
            } else {
              iconOff = svg.parentElement;
            }
          }
          cachedVolCtrl = { fill, iconOn, iconOff };
          return cachedVolCtrl;
        }
      }
      return null;
    }

    function syncRumbleVolumeUi(force) {
      if (!isRumbleHost) return;
      try {
        const v = getMainContentVideo();
        if (!v) return;
        if (!volHookedVideos.has(v)) {
          volHookedVideos.add(v);
          const onMediaAudioChange = () => syncRumbleVolumeUi(false);
          v.addEventListener("volumechange", onMediaAudioChange);
          v.addEventListener("playing", onMediaAudioChange);
          v.addEventListener("loadeddata", onMediaAudioChange);
        }
        const ctrl = findRumbleVolumeControls();
        if (!ctrl) return;

        const effectiveMuted = v.muted || v.volume <= 0.001 || userMuted || adMutedActive;
        const vol = Number.isFinite(v.volume) ? Math.max(0, Math.min(1, v.volume)) : 1;
        const expectedHeight = effectiveMuted
          ? "0px"
          : "calc(" + vol + " * (100% - 10px) + 10px)";

        const curH = (ctrl.fill.style.height || "").trim();
        const fillLooksZero = curH === "" || curH === "0" || curH === "0px" || curH === "0%";
        const iconOnHidden = !!(ctrl.iconOn && ctrl.iconOn.style.display === "none");
        const iconOffHidden = !!(ctrl.iconOff && ctrl.iconOff.style.display === "none");
        const domDesynced = effectiveMuted
          ? (!fillLooksZero || !iconOnHidden || iconOffHidden)
          : (fillLooksZero || iconOnHidden || !iconOffHidden);

        const stateKey = (effectiveMuted ? "M" : "U") + ":" + vol.toFixed(3);
        if (!force && !domDesynced && stateKey === lastSyncedVolKey) {
          return;
        }
        lastSyncedVolKey = stateKey;

        if (ctrl.iconOn) ctrl.iconOn.style.display = effectiveMuted ? "none" : "block";
        if (ctrl.iconOff) ctrl.iconOff.style.display = effectiveMuted ? "block" : "none";
        ctrl.fill.style.height = expectedHeight;
      } catch (_) {}
    }

    // Block native browser right-click menu across Rumble & nested ad frames and open widget Settings
    window.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      postTop({ afEvent: "open-settings" });
    }, true);

    function isElementVisible(el) {
      if (!el || !el.isConnected) return false;
      const st = getComputedStyle(el);
      if (!st || st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) <= 0.1) {
        return false;
      }
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    function isInsideAdContainer(el) {
      if (!el) return false;
      if (!isRumbleHost) return true; // Nested 3rd-party ad subframe
      try {
        if (typeof el.closest === "function" && el.closest(AD_CONTAINER_SEL)) {
          return true;
        }
      } catch (_) {}
      // Also inspect ancestors across Shadow DOM boundaries
      let cur = el;
      let depth = 0;
      while (cur && depth < 8) {
        const cls = typeof cur.className === "string" ? cur.className : "";
        const id = typeof cur.id === "string" ? cur.id : "";
        if (/(^|[\s_-])(ima|video-?ad|ad-?overlay|ad-?wrapper|ad-?container|rumbles-?ad|rac-?ad|ad-?banner|adui)([\s_-]|$)/i.test(cls + " " + id)) {
          return true;
        }
        cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
        depth += 1;
      }
      return false;
    }

    function isClickableControl(el) {
      if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return false;
      if (!isElementVisible(el)) return false;
      const st = getComputedStyle(el);
      if (st && st.pointerEvents === "none") return false;
      const r = el.getBoundingClientRect();
      return r.width >= 14 && r.width <= 260 && r.height >= 14 && r.height <= 90;
    }

    function getCleanLabel(el) {
      const txt = ((el.innerText || el.textContent || "")).replace(/\s+/g, " ").trim();
      const aria = (el.getAttribute("aria-label") || el.getAttribute("title") || "").replace(/\s+/g, " ").trim();
      return { txt, aria };
    }

    function findActionableAdControls() {
      const found = [];
      const explicitCandidates = queryAllDeep(
        'button, a, div, span, [role="button"], .videoAdUiSkipButton, .ima-skip-button, [class*="skip" i], [aria-label*="skip" i], [class*="close" i], [aria-label*="close" i], [aria-label*="dismiss" i]'
      );

      for (const el of explicitCandidates) {
        if (!isClickableControl(el)) continue;
        const { txt, aria } = getCleanLabel(el);
        const combined = (txt + " " + aria).trim();
        if (txt.length > 36) continue;
        if (PLAYER_CONTROL_GUARD_RE.test(combined)) continue;

        const inAd = isInsideAdContainer(el);
        const cls = (typeof el.className === "string" ? el.className : "").toLowerCase();

        // 1. Explicit skip / close-ad controls (safe anywhere in embed/ad frame)
        const isExplicitAdText =
          /^\s*(skip\s*ads?|close\s*ad)\b/i.test(txt) ||
          /^\s*(skip\s*ads?|close\s*ad)\b/i.test(aria) ||
          (/^\s*skip\s*$/i.test(txt) && (inAd || cls.includes("ad") || cls.includes("skip")));

        const isKnownSkipClass =
          cls.includes("videoaduiskipbutton") ||
          cls.includes("ima-skip-button") ||
          (inAd && cls.includes("skip"));

        // 2. Generic Close / Dismiss / × strictly scoped to verified ad containers or nested ad subframes
        const isScopedAdClose =
          inAd &&
          (
            /^\s*(close|dismiss|×|✕|✖|x)\s*$/i.test(txt) ||
            /^\s*(close|dismiss)\b/i.test(aria) ||
            cls.includes("close")
          );

        if (!isExplicitAdText && !isKnownSkipClass && !isScopedAdClose) continue;

        // Wait until any countdown finishes (e.g. "Skip Ad in 5", "Skip in 3s", "5")
        if (COUNTDOWN_RE.test(txt) || /^\d+$/.test(txt)) continue;

        const r = el.getBoundingClientRect();
        const isNativeBtn = el.tagName === "BUTTON" || el.getAttribute("role") === "button" || el.tagName === "A";
        const priority = (isExplicitAdText || isKnownSkipClass ? 0 : 2) + (isNativeBtn ? 0 : 1);
        found.push({ el, area: r.width * r.height, priority });
      }

      // Prefer explicit native skip/close-ad buttons first, then deepest (smallest area) clickable leaf
      found.sort((a, b) => a.priority - b.priority || a.area - b.area);
      return found.map((x) => x.el);
    }

    function isAdMediaUrl(rawUrl) {
      if (!rawUrl || typeof rawUrl !== "string") return false;
      const src = rawUrl.toLowerCase();
      return (
        src.includes("/rac/creatives/") ||
        src.includes("ads.rmbl.ws") ||
        src.includes("doubleclick.net") ||
        src.includes("googlesyndication.com") ||
        src.includes("2mdn.net")
      );
    }

    function hasAdIndicator() {
      // NEVER trigger on bare ad containers or bare iframes — Rumble/IMA keep persistent empty
      // containers and bridge3.*.html iframes visible in the DOM permanently even with no ad!

      // 1. Live visible ad badges / countdown text ("Ad 1 of 2", "Ad 2 of 2", "Ad · 0:15", "Skip in 5", "Skip Ad", "Close Ad", "Advertisement")
      const labelNodes = queryAllDeep('button, a, div, span, [role="button"]');
      const strongIndicatorRe =
        /\b(skip\s*(ad|ads|in\s*\d+)|close\s*ad)\b|^(ad\s*[·•:\-]\s*\d+|ad\s+\d+\s*(of|\/)\s*\d+|ad\s+will\s+end|ad\s+ends\s+in|ad\s+\d+:\d+|advertisement)$/i;
      const scopedAdBadgeRe = /^ad$/i;
      for (const el of labelNodes) {
        if (el.children.length > 2) continue;
        const txt = ((el.innerText || el.textContent || "")).replace(/\s+/g, " ").trim();
        if (!txt || txt.length > 44) continue;
        const matches =
          strongIndicatorRe.test(txt) ||
          (scopedAdBadgeRe.test(txt) && isInsideAdContainer(el));
        if (matches && isElementVisible(el)) {
          const r = el.getBoundingClientRect();
          if (r.width >= 10 && r.width <= 280 && r.height >= 10 && r.height <= 96) return true;
        }
      }

      // 2. Actually playing, visible ad <video> (NEVER matches paused/hidden/skipped/blocked ad videos or main Rumble stream!)
      const vids = getVideos();
      return vids.some((v) => {
        if (v.paused || v.ended || v.readyState < 2 || !isElementVisible(v)) {
          return false;
        }
        const src = (v.currentSrc || v.src || "").toLowerCase();
        // Explicit ad creative URL (e.g. cdn.rumble.cloud/rac/creatives/*, ads.rmbl.ws, IMA/DoubleClick)
        if (isAdMediaUrl(src)) {
          return true;
        }
        // Never treat main Rumble MSE blob stream or core Rumble CDN media as an ad
        if (
          !src ||
          src.startsWith("blob:") ||
          src.includes(".1a-1791.com") ||
          src.includes(".rumble.cloud") ||
          /\.m3u8(\?|$)/i.test(src)
        ) {
          return false;
        }
        // Secondary short playing video inside a verified ad container or nested non-Rumble ad subframe
        return (
          isInsideAdContainer(v) &&
          v.currentTime > 0 &&
          Number.isFinite(v.duration) &&
          v.duration > 0 &&
          v.duration <= 90 &&
          v.currentTime < v.duration
        );
      });
    }

    function realClick(el) {
      if (!el) return;
      try {
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width * 0.5;
        const cy = r.top + r.height * 0.5;
        const common = {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          clientX: cx,
          clientY: cy,
          button: 0,
          buttons: 1,
        };
        if (typeof PointerEvent === "function") {
          el.dispatchEvent(new PointerEvent("pointerdown", common));
        }
        el.dispatchEvent(new MouseEvent("mousedown", common));
        if (typeof PointerEvent === "function") {
          el.dispatchEvent(new PointerEvent("pointerup", { ...common, buttons: 0 }));
        }
        el.dispatchEvent(new MouseEvent("mouseup", { ...common, buttons: 0 }));
        if (typeof el.click === "function") {
          el.click();
        } else {
          el.dispatchEvent(new MouseEvent("click", { ...common, buttons: 0 }));
        }
      } catch (_) {}
    }

    function tickAdHandler() {
      try {
        const now = Date.now();
        const media = getMedia();
        const mainVid = isRumbleHost ? getMainContentVideo() : null;
        if (mainVid) hookMainVideoPlayback(mainVid);

        if (userMuted) {
          for (const m of media) {
            if (!m.muted) {
              try { m.muted = true; } catch (_) {}
            }
          }
        }

        const controls = findActionableAdControls();
        const adActive = controls.length > 0 || hasAdIndicator();

        if (adActive) {
          lastAdSeenAt = now;

          // Immediately mute all local media + maintain OS-level WebView mute
          for (const m of media) {
            if (!m.muted) {
              try { m.muted = true; } catch (_) {}
            }
          }
          if (!adMutedActive || now - lastMuteHeartbeatAt >= MUTE_HEARTBEAT_MS) {
            adMutedActive = true;
            lastMuteHeartbeatAt = now;
            postTop({ afEvent: "ad-mute", muted: true });
          }

          // Click ready non-countdown skip/close controls continuously (per-element 1.2s retry cooldown)
          for (const btn of controls) {
            const prev = clickedAt.get(btn) || 0;
            if (now - prev >= CLICK_RETRY_COOLDOWN_MS) {
              clickedAt.set(btn, now);
              realClick(btn);
              break; // Click top-priority control per tick; next tick handles any replacement/second ad
            }
          }
        } else if (adMutedActive) {
          // Hold mute across the ~2.5s transition gap between Ad #1 ending and Ad #2 mounting
          for (const m of media) {
            if (!m.muted) {
              try { m.muted = true; } catch (_) {}
            }
          }
          if (now - lastAdSeenAt >= MUTE_COOLDOWN_MS) {
            adMutedActive = false;
            if (!userMuted) {
              for (const m of media) {
                if (!isAdMediaUrl(m.currentSrc || m.src || "") && (!m.paused || isElementVisible(m))) {
                  try { m.muted = false; } catch (_) {}
                }
              }
            }
            postTop({ afEvent: "ad-mute", muted: false });
            syncRumbleVolumeUi(true);
            if (isRumbleHost && !userPausedManually && mainVid && mainVid.paused && !mainVid.ended) {
              autoplayDesired = true;
              autoplayDeadline = Math.max(autoplayDeadline, now + 6000);
            }
          }
        }

        if (isRumbleHost && autoplayDesired && !userPausedManually && !adActive && !adMutedActive) {
          if (now < autoplayDeadline) {
            attemptRumbleAutoplay(now);
          } else {
            autoplayDesired = false;
          }
        }

        syncRumbleVolumeUi(false);
      } catch (_) {}
    }

    setInterval(tickAdHandler, 250);
  } catch (_) {}
})();