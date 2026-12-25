#!/usr/bin/env bash
# Prints the settings that make a release build accept one exact browser engine, by its SHA-256:
#   bash scripts/pin-browser.sh <windows-x64|macos-arm64|macos-x64|linux-x64|linux-arm64> >>"$GITHUB_ENV"
set -euo pipefail
pins=$(cd "$(dirname "$0")/.." && pwd)/apps/browser-engine/pins.json
hash=$(jq -er --arg t "$1" '.sha256[$t]' "$pins" | tr -d '\r')
[[ "$hash" =~ ^[0-9a-f]{64}$ ]]
echo "HITTAB_BROWSER_ENGINE_SOURCE=$(jq -er .source "$pins" | tr -d '\r')"
echo "HITTAB_BROWSER_ENGINE_TRUST=sha256:$hash"
