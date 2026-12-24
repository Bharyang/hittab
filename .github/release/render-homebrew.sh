#!/usr/bin/env bash
# render-homebrew.sh <sign-macos dir> <build-archives dir> <tap dir>: writes Formula hittab-v2.rb with the
# hashes of the signed macOS and the Linux archives.
. "$(dirname "$0")/lib.sh"

macos=$1 archives=$2 tap=$3
sum() { sha256 "$1" | cut -c1-64; }
base="https://hittab.com/files/bin/$HITTAB_VERSION"
cat > "$tap/hittab-v2.rb" <<FORMULA
# typed: false
# frozen_string_literal: true

class HittabV2 < Formula
  desc "HitTab V2 - the AI coding agent for the terminal"
  homepage "https://github.com/YOUR-GITHUB-ORG/hittab"
  version "$HITTAB_VERSION"
  license "MIT"

  depends_on "ripgrep"
  conflicts_with "hittab", because: "both install an hittab binary"

  on_macos do
    if Hardware::CPU.arm?
      url "$base/hittab-darwin-arm64.zip"
      sha256 "$(sum "$macos/hittab-darwin-arm64.zip")"
    else
      url "$base/hittab-darwin-x64-baseline.zip"
      sha256 "$(sum "$macos/hittab-darwin-x64-baseline.zip")"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "$base/hittab-linux-arm64.tar.gz"
      sha256 "$(sum "$archives/hittab-linux-arm64.tar.gz")"
    else
      url "$base/hittab-linux-x64-baseline.tar.gz"
      sha256 "$(sum "$archives/hittab-linux-x64-baseline.tar.gz")"
    end
  end

  def install
    bin.install "hittab"
  end
end
FORMULA
cat "$tap/hittab-v2.rb"
