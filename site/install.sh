#!/usr/bin/env bash
set -euo pipefail

NO_LAUNCH=0
for arg in "$@"; do
  case "$arg" in
    --no-launch) NO_LAUNCH=1 ;;
    *) ;;
  esac
done

OS_NAME="$(uname -s)"

TMP_DIR=""
MOUNT_DIR=""

install_macos() {
  local APP_NAME="Active Frequency.app"
  local DMG_URL="https://active-frequency.pages.dev/downloads/ActiveFrequency-macOS-Universal.dmg"
  local INSTALL_DIR="${INSTALL_DIR:-/Applications}"

  TMP_DIR="$(mktemp -d /tmp/active-frequency-install.XXXXXX)"
  MOUNT_DIR="$TMP_DIR/mount"
  local DMG_PATH="$TMP_DIR/ActiveFrequency-macOS-Universal.dmg"
  mkdir -p "$MOUNT_DIR"

  cleanup_mac() {
    if [ -n "${MOUNT_DIR:-}" ] && [ -d "$MOUNT_DIR" ] && mount | grep -q "on $MOUNT_DIR "; then
      hdiutil detach "$MOUNT_DIR" -quiet 2>/dev/null || hdiutil detach "$MOUNT_DIR" -force -quiet 2>/dev/null || true
    fi
    if [ -n "${TMP_DIR:-}" ]; then
      rm -rf "$TMP_DIR" 2>/dev/null || true
    fi
  }
  trap cleanup_mac EXIT

  echo ""
  echo "  Active Frequency (AF.) — macOS Universal Installer"
  echo "  Downloading Apple Silicon + Intel build..."
  echo ""

  curl -fL --progress-bar "$DMG_URL" -o "$DMG_PATH"

  echo "  Mounting disk image..."
  hdiutil attach "$DMG_PATH" -nobrowse -readonly -quiet -mountpoint "$MOUNT_DIR"

  local SRC_APP="$MOUNT_DIR/$APP_NAME"
  if [ ! -d "$SRC_APP" ]; then
    echo "Error: Could not find '$APP_NAME' inside disk image." >&2
    exit 1
  fi

  mkdir -p "$INSTALL_DIR" 2>/dev/null || true
  local USE_SUDO=0
  if [ ! -w "$INSTALL_DIR" ]; then
    if sudo -n true 2>/dev/null; then
      USE_SUDO=1
    else
      INSTALL_DIR="$HOME/Applications"
      mkdir -p "$INSTALL_DIR"
      echo "  Note: /Applications is not writable without admin privileges; installing to $INSTALL_DIR."
    fi
  fi

  local TARGET_APP="$INSTALL_DIR/$APP_NAME"

  if [ "$NO_LAUNCH" -eq 0 ] && pgrep -x "active-frequency" >/dev/null 2>&1; then
    echo "  Closing running Active Frequency instance..."
    pkill -x "active-frequency" 2>/dev/null || true
    sleep 0.5
  fi

  echo "  Installing to $TARGET_APP..."
  if [ "$USE_SUDO" -eq 1 ]; then
    sudo rm -rf "$TARGET_APP"
    sudo ditto "$SRC_APP" "$TARGET_APP"
    sudo xattr -cr "$TARGET_APP" 2>/dev/null || true
  else
    rm -rf "$TARGET_APP"
    ditto "$SRC_APP" "$TARGET_APP"
    xattr -cr "$TARGET_APP" 2>/dev/null || true
  fi

  echo "  Verifying application signature..."
  codesign --verify --deep --strict "$TARGET_APP"

  hdiutil detach "$MOUNT_DIR" -quiet 2>/dev/null || true

  echo ""
  echo "  ✓ Active Frequency installed to $TARGET_APP"
  if [ "$NO_LAUNCH" -eq 0 ]; then
    echo "  Launching Active Frequency..."
    open "$TARGET_APP"
  else
    echo "  (--no-launch set; skipping app launch)"
  fi
  echo ""
}

install_linux() {
  local ARCH
  ARCH="$(uname -m)"
  if [ "$ARCH" != "x86_64" ] && [ "$ARCH" != "amd64" ]; then
    echo "Error: Active Frequency Linux builds currently support x86_64 (detected: $ARCH)." >&2
    exit 1
  fi

  local APPIMAGE_URL="https://active-frequency.pages.dev/downloads/ActiveFrequency-Linux-x64.AppImage"
  local MANIFEST_URL="https://active-frequency.pages.dev/latest.json"
  local BIN_DIR="${INSTALL_DIR:-$HOME/.local/bin}"
  local TARGET_PATH="$BIN_DIR/ActiveFrequency.AppImage"
  local APPS_DIR="$HOME/.local/share/applications"
  local ICON_DIR="$HOME/.local/share/icons/hicolor/scalable/apps"
  local ICON_PATH="$ICON_DIR/active-frequency.svg"
  local DESKTOP_PATH="$APPS_DIR/active-frequency.desktop"

  TMP_DIR="$(mktemp -d /tmp/active-frequency-linux.XXXXXX)"
  local TMP_APPIMAGE="$TMP_DIR/ActiveFrequency-Linux-x64.AppImage"

  cleanup_linux() {
    if [ -n "${TMP_DIR:-}" ]; then
      rm -rf "$TMP_DIR" 2>/dev/null || true
    fi
  }
  trap cleanup_linux EXIT

  echo ""
  echo "  Active Frequency (AF.) — Linux x86_64 Installer (Zero-Sudo)"
  echo "  Downloading portable AppImage..."
  echo ""

  curl -fL --progress-bar "$APPIMAGE_URL" -o "$TMP_APPIMAGE"
  chmod +x "$TMP_APPIMAGE"

  # Verify SHA-256 against latest.json manifest when available
  if command -v sha256sum >/dev/null 2>&1; then
    local EXPECTED_SHA=""
    EXPECTED_SHA="$(curl -fsSL "$MANIFEST_URL" 2>/dev/null | sed -n 's/.*"sha256_linux_x64"[[:space:]]*:[[:space:]]*"\([0-9a-fA-F]\{64\}\)".*/\1/p' | head -n 1 || true)"
    if [ -n "$EXPECTED_SHA" ]; then
      local ACTUAL_SHA
      ACTUAL_SHA="$(sha256sum "$TMP_APPIMAGE" | awk '{print $1}')"
      if [ "${ACTUAL_SHA,,}" != "${EXPECTED_SHA,,}" ]; then
        echo "Error: SHA-256 checksum mismatch!" >&2
        echo "  Expected: $EXPECTED_SHA" >&2
        echo "  Actual:   $ACTUAL_SHA" >&2
        exit 1
      fi
      echo "  ✓ SHA-256 verified ($ACTUAL_SHA)"
    fi
  fi

  mkdir -p "$BIN_DIR" "$APPS_DIR" "$ICON_DIR"

  if [ "$NO_LAUNCH" -eq 0 ] && pgrep -x "active-frequency" >/dev/null 2>&1; then
    echo "  Closing running Active Frequency instance..."
    pkill -x "active-frequency" 2>/dev/null || true
    sleep 0.4
  fi

  # Atomic install into ~/.local/bin
  mv -f "$TMP_APPIMAGE" "$TARGET_PATH"
  chmod 0755 "$TARGET_PATH"

  # Write crisp vector app icon
  cat > "$ICON_PATH" <<'EOF'
<svg viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
  <rect width="36" height="36" rx="6" fill="#08090C"/>
  <rect x="0.6" y="0.6" width="34.8" height="34.8" rx="5.4" stroke="#FF2E2E" stroke-width="1.2"/>
  <path fill-rule="evenodd" clip-rule="evenodd" d="M10.4 10H17V26H14.4V20.4H9.6V26H7V13.4L10.4 10ZM14.4 12.6H11.5L9.6 14.5V17.8H14.4V12.6Z" fill="#F1F1EC"/>
  <path d="M19 10H29V12.6H21.6V17.6H27.4V20.2H21.6V26H19V10Z" fill="#F1F1EC"/>
  <rect x="26.4" y="23.4" width="2.6" height="2.6" fill="#FF2E2E"/>
</svg>
EOF

  # Detect libfuse2; if absent (Ubuntu 22.04/24.04+ default), automatically enable extract-and-run
  local HAS_FUSE2=0
  if (command -v ldconfig >/dev/null 2>&1 && ldconfig -p 2>/dev/null | grep -q 'libfuse\.so\.2') \
     || [ -e /usr/lib/libfuse.so.2 ] \
     || [ -e /usr/lib64/libfuse.so.2 ] \
     || [ -e /usr/lib/x86_64-linux-gnu/libfuse.so.2 ] \
     || [ -e /lib/x86_64-linux-gnu/libfuse.so.2 ]; then
    HAS_FUSE2=1
  fi

  local EXEC_LINE="\"$TARGET_PATH\""
  if [ "$HAS_FUSE2" -eq 0 ]; then
    EXEC_LINE="env APPIMAGE_EXTRACT_AND_RUN=1 \"$TARGET_PATH\""
    echo "  Note: libfuse2 not detected — configured automatic extract-and-run mode (zero sudo)."
  fi

  cat > "$DESKTOP_PATH" <<EOF
[Desktop Entry]
Type=Application
Name=Active Frequency
Comment=Live desktop show alerts and ad-free Rumble player
Exec=$EXEC_LINE
Icon=$ICON_PATH
Terminal=false
Categories=AudioVideo;Network;Utility;
StartupWMClass=active-frequency
EOF

  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APPS_DIR" 2>/dev/null || true
  fi

  # Non-blocking GStreamer H.264/HLS preflight hint for embedded Rumble video playback
  if command -v gst-inspect-1.0 >/dev/null 2>&1; then
    if ! gst-inspect-1.0 avdec_h264 >/dev/null 2>&1 && ! gst-inspect-1.0 openh264dec >/dev/null 2>&1; then
      echo ""
      echo "  Tip: For smooth H.264/HLS stream playback in WebKitGTK, ensure GStreamer codecs are installed:"
      echo "    Ubuntu/Debian/Mint: sudo apt install gstreamer1.0-libav gstreamer1.0-plugins-good gstreamer1.0-plugins-bad"
      echo "    Fedora:             sudo dnf install gstreamer1-libav gstreamer1-plugins-good gstreamer1-plugins-bad-free"
    fi
  fi

  echo ""
  echo "  ✓ Active Frequency installed to $TARGET_PATH"
  echo "  ✓ App menu launcher written to $DESKTOP_PATH"
  if [ "$NO_LAUNCH" -eq 0 ]; then
    echo "  Launching Active Frequency..."
    if [ "$HAS_FUSE2" -eq 0 ]; then
      APPIMAGE_EXTRACT_AND_RUN=1 nohup "$TARGET_PATH" >/dev/null 2>&1 &
    else
      nohup "$TARGET_PATH" >/dev/null 2>&1 &
    fi
  else
    echo "  (--no-launch set; skipping app launch)"
  fi
  echo ""
}

case "$OS_NAME" in
  Darwin)
    install_macos
    ;;
  Linux)
    install_linux
    ;;
  *)
    echo "Error: Unsupported OS '$OS_NAME'. Windows users can download directly at https://active-frequency.pages.dev/" >&2
    exit 1
    ;;
esac
