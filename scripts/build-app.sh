#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
workspace=$(CDPATH= cd -- "$script_dir/.." && pwd)
build_root="$workspace/build"
app_path="$build_root/Codex Speaking Companion.app"
install -d "$build_root"
staging_root=$(mktemp -d "$build_root/.app-build.XXXXXX")
staging_app="$staging_root/Codex Speaking Companion.app"
contents_path="$staging_app/Contents"
previous_app="$build_root/.app-previous-$$.app"
iconset_path="$staging_root/AppIcon.iconset"

cleanup() {
  case "$staging_root" in
    "$build_root"/.app-build.*)
      /bin/rm -rf "$staging_root"
      ;;
  esac
}
trap cleanup EXIT HUP INT TERM

cd "$workspace"
swift build -c release --product CodexSpeakingLiveShell
binary_dir=$(swift build -c release --show-bin-path)

install -d "$contents_path/MacOS"
install -d "$contents_path/Resources/live/public"
install -m 755 \
  "$binary_dir/CodexSpeakingLiveShell" \
  "$contents_path/MacOS/CodexSpeakingCompanion"
install -m 644 \
  "$workspace/Resources/Info.plist" \
  "$contents_path/Info.plist"
install -m 644 \
  "$workspace/live/bridge.mjs" \
  "$workspace/live/config.mjs" \
  "$workspace/live/core.mjs" \
  "$workspace/live/rolling-summary.mjs" \
  "$workspace/live/turn-lifecycle.mjs" \
  "$contents_path/Resources/live/"
install -m 644 \
  "$workspace/live/public/index.html" \
  "$workspace/live/public/app.js" \
  "$workspace/live/public/styles.css" \
  "$workspace/live/public/orb.png" \
  "$contents_path/Resources/live/public/"

install -d "$iconset_path"
for size in 16 32 128 256 512; do
  /usr/bin/sips -z "$size" "$size" \
    "$workspace/live/public/orb.png" \
    --out "$iconset_path/icon_${size}x${size}.png" >/dev/null
  doubled=$((size * 2))
  /usr/bin/sips -z "$doubled" "$doubled" \
    "$workspace/live/public/orb.png" \
    --out "$iconset_path/icon_${size}x${size}@2x.png" >/dev/null
done
/usr/bin/iconutil \
  -c icns \
  "$iconset_path" \
  -o "$contents_path/Resources/AppIcon.icns"

/usr/bin/codesign \
  --force \
  --sign - \
  --identifier dev.codex-speaking-companion.app \
  "$staging_app"

if [ -e "$previous_app" ]; then
  printf '%s\n' "Refusing unexpected staging backup: $previous_app" >&2
  exit 1
fi
if [ -e "$app_path" ]; then
  mv "$app_path" "$previous_app"
fi
if ! mv "$staging_app" "$app_path"; then
  if [ -e "$previous_app" ]; then
    mv "$previous_app" "$app_path"
  fi
  exit 1
fi
if [ -e "$previous_app" ]; then
  /bin/rm -rf "$previous_app"
fi

printf '%s\n' "$app_path"
