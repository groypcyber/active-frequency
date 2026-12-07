#!/usr/bin/env bash
# Split a release artifact into OTA chunks. The published client uses
# 18,874,368-byte parts for the Linux AppImage and a single part for Windows.
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "usage: $0 <artifact> <output-dir> [part-size-bytes]" >&2
  exit 1
fi

ARTIFACT="$1"
OUT="$2"
PART_SIZE="${3:-18874368}"
PREFIX="$(basename "${ARTIFACT%.*}")"
PREFIX="${PREFIX//[^A-Za-z0-9._-]/_}"
mkdir -p "$OUT"

split -b "$PART_SIZE" -d -a 1 "$ARTIFACT" "$OUT/${PREFIX}.part"

echo "parts:"
for part in "$OUT/${PREFIX}".part*; do
  printf '%s\t%s\n' "$(stat -c %s "$part")" "$part"
done

echo
echo "sha256: $(sha256sum "$ARTIFACT" | cut -d' ' -f1)"
