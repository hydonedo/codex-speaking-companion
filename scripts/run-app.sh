#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
workspace=$(CDPATH= cd -- "$script_dir/.." && pwd)
app_path="$workspace/build/Codex Speaking Companion.app"

if /usr/bin/pgrep -x CodexSpeakingCompanion >/dev/null; then
  printf '%s\n' "Codex Speaking Companion is already running."
  exit 2
fi

"$workspace/scripts/build-app.sh"
exec /usr/bin/open "$app_path"
