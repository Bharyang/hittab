#!/usr/bin/env bash
# update-manifest.sh <version> <dir>: prints hittab-update.json, which installed apps read from the newest GitHub
# release to find a newer version. It lists the files of a release that are in <dir>, with their size and SHA-256.
# The names are the ones rune-update asks for: an installed Mac app asks for darwin-*, and macos-*-dmg is its manual download.
set -euo pipefail
version=$1 dir=$2
[[ $version =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || { echo "not a release version: $version" >&2; exit 1; }
sequence=$((BASH_REMATCH[1] * 1000000 + BASH_REMATCH[2] * 1000 + BASH_REMATCH[3]))
targets='{}'
while read -r key name; do
  [ -s "$dir/$name" ] || continue
  targets=$(jq -c --arg key "$key" --arg url "https://github.com/Bharyang/hittab/releases/download/v$version/$name" \
    --arg sha "$(openssl dgst -sha256 -r < "$dir/$name" | cut -d' ' -f1)" --argjson size "$(wc -c < "$dir/$name" | tr -d ' ')" \
    '.[$key] = {url: $url, size: $size, sha256: $sha}' <<< "$targets")
done <<'LIST'
windows-x64-zst hittab-update-windows-x64.tar.zst
windows-x64-setup HitTab-Setup-x64.exe
darwin-aarch64 hittab-update-mac-arm64.tar.zst
darwin-x86_64 hittab-update-mac-x64.tar.zst
macos-arm64-dmg HitTab-mac-arm64.dmg
macos-x64-dmg HitTab-mac-x64.dmg
linux-x64-appimage HitTab-x64.AppImage
linux-arm64-appimage HitTab-arm64.AppImage
linux-x64-deb HitTab-amd64.deb
linux-arm64-deb HitTab-arm64.deb
linux-x64-rpm HitTab-x86_64.rpm
linux-arm64-rpm HitTab-aarch64.rpm
LIST
jq -n --arg version "$version" --argjson sequence "$sequence" --argjson targets "$targets" \
  '{schema: 1, app: "hittab", artifact: "desktop", channel: "stable", sequence: $sequence,
    release: {version: $version, rollout_percent: 100, required: false,
      notes_url: "https://github.com/Bharyang/hittab/releases/tag/v\($version)", targets: $targets}}'
