#!/bin/sh
# Runs hittab-native against the elected hittab background service, as the root `dev:live` does for the
# TypeScript TUI: the dev storage channel, the service's URL, and its private password.
#
# Usage: script/live.sh [hittab-native arguments...]
set -eu

rs=$(cd "$(dirname "$0")/.." && pwd)
server=$(hittab service status)
HITTAB_PASSWORD=$(hittab service get password)
HITTAB_TUI_CHANNEL=dev
export HITTAB_PASSWORD HITTAB_TUI_CHANNEL
# Builds from the workspace so cargo reads .cargo/config.toml, then runs in the caller's directory.
(cd "$rs" && cargo build --quiet --bin hittab-native)
exec "$rs/target/debug/hittab-native" "$@" --server "$server"
