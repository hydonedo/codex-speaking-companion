#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
workspace=$(CDPATH= cd -- "$script_dir/.." && pwd)
bundle_name="Codex Speaking Companion.app"
source_app="$workspace/build/$bundle_name"
expected_bundle_identifier="dev.codex-speaking-companion.app"
expected_executable="CodexSpeakingCompanion"

if /usr/bin/pgrep -x "$expected_executable" >/dev/null; then
  printf '%s\n' \
    "Codex Speaking Companion is running. Quit it before installing." >&2
  exit 2
fi

if [ -n "${CODEX_SPEAKING_INSTALL_ROOT:-}" ]; then
  install_root=$CODEX_SPEAKING_INSTALL_ROOT
  register_after_install=0
else
  : "${HOME:?HOME is required to locate the user Applications folder}"
  install_root="$HOME/Applications"
  register_after_install=1
fi

case "$install_root" in
  /*)
    ;;
  *)
    printf '%s\n' "Refusing unsafe installation root: $install_root" >&2
    exit 1
    ;;
esac
case "$install_root" in
  "/"|"/Applications"|"//Applications")
    printf '%s\n' "Refusing protected installation root: $install_root" >&2
    exit 1
    ;;
esac

/usr/bin/install -d "$install_root"
target_app="$install_root/$bundle_name"
lock_dir="$install_root/.codex-speaking-companion-install.lock"
staging_root=""
staging_app=""
previous_app="$install_root/.codex-speaking-companion-previous-$$.app"
replacement_pending=0
lock_acquired=0

cleanup() {
  if \
    [ "$replacement_pending" -eq 1 ] \
    && [ ! -e "$target_app" ] \
    && [ -e "$previous_app" ]
  then
    /bin/mv "$previous_app" "$target_app"
    replacement_pending=0
  fi
  case "$staging_root" in
    "$install_root"/.codex-speaking-companion-install.*)
      /bin/rm -rf "$staging_root"
      ;;
  esac
  if [ "$lock_acquired" -eq 1 ]; then
    /bin/rmdir "$lock_dir"
    lock_acquired=0
  fi
}
trap cleanup EXIT HUP INT TERM

if ! /bin/mkdir "$lock_dir"; then
  printf '%s\n' \
    "Another Codex Speaking Companion installation is in progress." >&2
  exit 73
fi
lock_acquired=1

case "${1:-}" in
  "")
    "$workspace/scripts/build-app.sh"
    ;;
  "--from-current-build")
    ;;
  *)
    printf '%s\n' \
      "Usage: ./scripts/install-app.sh [--from-current-build]" >&2
    exit 64
    ;;
esac

source_identifier=$(
  /usr/bin/plutil -extract CFBundleIdentifier raw \
    "$source_app/Contents/Info.plist" 2>/dev/null \
    || true
)
if [ "$source_identifier" != "$expected_bundle_identifier" ]; then
  printf '%s\n' \
    "Refusing source App with unexpected bundle identifier." >&2
  exit 1
fi
/usr/bin/plutil -lint "$source_app/Contents/Info.plist" >/dev/null
if [ ! -x "$source_app/Contents/MacOS/$expected_executable" ]; then
  printf '%s\n' "Source App executable is missing." >&2
  exit 1
fi
/usr/bin/codesign --verify --deep --strict "$source_app"
source_bundle_version=$(
  /usr/bin/plutil -extract CFBundleVersion raw \
    "$source_app/Contents/Info.plist"
)
case "$source_bundle_version" in
  ""|*[!0-9]*)
    printf '%s\n' "Source App bundle version must be an integer." >&2
    exit 1
    ;;
esac
if [ "$source_bundle_version" -gt 9899 ]; then
  printf '%s\n' "Source App bundle version is too large to prioritize safely." >&2
  exit 1
fi
installed_bundle_version=$((source_bundle_version + 100))

if [ -L "$target_app" ]; then
  printf '%s\n' "Refusing to replace a symbolic link: $target_app" >&2
  exit 1
fi
if [ -e "$target_app" ]; then
  target_identifier=$(
    /usr/bin/plutil -extract CFBundleIdentifier raw \
      "$target_app/Contents/Info.plist" 2>/dev/null \
      || true
  )
  if [ "$target_identifier" != "$expected_bundle_identifier" ]; then
    printf '%s\n' \
      "Refusing to replace an unrelated App: $target_app" >&2
    exit 1
  fi
fi

staging_root=$(
  /usr/bin/mktemp -d \
    "$install_root/.codex-speaking-companion-install.XXXXXX"
)
staging_app="$staging_root/$bundle_name"

/usr/bin/ditto "$source_app" "$staging_app"
/usr/bin/plutil -replace CFBundleVersion \
  -string "$installed_bundle_version" \
  "$staging_app/Contents/Info.plist"
/usr/bin/codesign \
  --force \
  --deep \
  --sign - \
  --identifier "$expected_bundle_identifier" \
  "$staging_app"
/usr/bin/codesign --verify --deep --strict "$staging_app"
staging_identifier=$(
  /usr/bin/plutil -extract CFBundleIdentifier raw \
    "$staging_app/Contents/Info.plist"
)
if [ "$staging_identifier" != "$expected_bundle_identifier" ]; then
  printf '%s\n' \
    "Staged App bundle identifier changed during installation." >&2
  exit 1
fi
if [ ! -x "$staging_app/Contents/MacOS/$expected_executable" ]; then
  printf '%s\n' "Staged App executable is missing." >&2
  exit 1
fi

if [ -e "$previous_app" ]; then
  printf '%s\n' \
    "Refusing unexpected installation backup: $previous_app" >&2
  exit 1
fi
if [ -e "$target_app" ]; then
  replacement_pending=1
  /bin/mv "$target_app" "$previous_app"
fi
if ! /bin/mv "$staging_app" "$target_app"; then
  if [ -e "$previous_app" ]; then
    /bin/mv "$previous_app" "$target_app"
  fi
  exit 1
fi
replacement_pending=0
if [ -e "$previous_app" ]; then
  case "$previous_app" in
    "$install_root"/.codex-speaking-companion-previous-*.app)
      /bin/rm -rf "$previous_app"
      ;;
  esac
fi

/usr/bin/codesign --verify --deep --strict "$target_app"
target_bundle_version=$(
  /usr/bin/plutil -extract CFBundleVersion raw \
    "$target_app/Contents/Info.plist"
)
if [ "$target_bundle_version" != "$installed_bundle_version" ]; then
  printf '%s\n' "Installed App bundle version is incorrect." >&2
  exit 1
fi

if [ "$register_after_install" -eq 1 ]; then
  launch_services_register="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
  if [ ! -x "$launch_services_register" ]; then
    printf '%s\n' "Launch Services registration tool is unavailable." >&2
    exit 1
  fi
  "$launch_services_register" -f "$target_app"
  resolved_app=$(
    /usr/bin/swift -e \
      'import AppKit; print(NSWorkspace.shared.urlForApplication(withBundleIdentifier: "dev.codex-speaking-companion.app")?.path ?? "nil")'
  )
  if [ "$resolved_app" != "$target_app" ]; then
    printf '%s\n' \
      "Launch Services did not select the installed App." >&2
    exit 1
  fi
fi

printf '%s\n' "$target_app"
