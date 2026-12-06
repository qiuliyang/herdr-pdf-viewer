#!/usr/bin/env bash
set -euo pipefail

HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DST_MOD="$HERDR_HOME/mods/pdf-viewer"

echo "Installing pdf-viewer to $DST_MOD ..."
mkdir -p "$DST_MOD"
cp "$SCRIPT_DIR/mods/pdf-viewer/mod.json" "$DST_MOD/mod.json"
cp "$SCRIPT_DIR/mods/pdf-viewer/link.js"  "$DST_MOD/link.js"
cp "$SCRIPT_DIR/mods/pdf-viewer/main.js"  "$DST_MOD/main.js"

if command -v herdr-app >/dev/null 2>&1; then
  if [ ! -d "$HERDR_HOME/mods/files-pdf" ]; then
    herdr-app do mod.clone '{"name":"files","as":"files-pdf"}' || true
  fi
  if [ ! -f "$HERDR_HOME/layouts/main-pdf.json" ]; then
    herdr-app do layout.clone '{"name":"main","as":"main-pdf"}' || true
  fi
  herdr-app check "$DST_MOD"
  echo "Note: Open $HERDR_HOME/layouts/main-pdf.json to confirm link_handlers includes \"pdf-viewer\"."
else
  echo "herdr-app not found on PATH; copied mods/pdf-viewer only."
fi

echo "Done!"
