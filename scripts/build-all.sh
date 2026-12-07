#!/usr/bin/env bash
# Build Active Frequency for the host platform and stage artifacts into site/downloads.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! command -v cargo >/dev/null 2>&1; then
  echo "error: cargo not found. Install Rust from https://rustup.rs" >&2
  exit 1
fi

if ! cargo tauri --version >/dev/null 2>&1; then
  echo "Installing tauri-cli…"
  cargo install tauri-cli --version "^2" --locked
fi

mkdir -p site/downloads
cd src-tauri

case "$(uname -s)" in
  Linux)
    cargo tauri build --bundles deb,rpm,appimage
    ;;
  Darwin)
    if rustup target list --installed | grep -q aarch64-apple-darwin; then
      cargo tauri build --target universal-apple-darwin
    else
      cargo tauri build
    fi
    ;;
  *)
    cargo tauri build
    ;;
esac

echo
echo "Artifacts:"
find "$ROOT/src-tauri/target" -maxdepth 4 -type f \
  \( -name '*.deb' -o -name '*.rpm' -o -name '*.AppImage' -o -name '*.dmg' -o -name '*.exe' \) \
  -printf '%s\t%p\n' | sort -n
