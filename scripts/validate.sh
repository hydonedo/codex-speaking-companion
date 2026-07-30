#!/bin/zsh
set -euo pipefail

script_dir=${0:A:h}
workspace=${script_dir:h}
app_path="$workspace/build/Codex Speaking Companion.app"
validation_data=""
install_validation_root=""

cleanup() {
  case "$validation_data" in
    /tmp/codex-speaking-public-validation.*)
      /bin/rm -rf "$validation_data"
      ;;
  esac
  case "$install_validation_root" in
    /tmp/codex-speaking-install-validation.*)
      /bin/rm -rf "$install_validation_root"
      ;;
  esac
}
trap cleanup EXIT HUP INT TERM

cd "$workspace"

/usr/bin/env node --check live/bridge.mjs
/usr/bin/env node --check live/config.mjs
/usr/bin/env node --check live/core.mjs
/usr/bin/env node --check live/rolling-summary.mjs
/usr/bin/env node --check live/turn-lifecycle.mjs
/usr/bin/env node --check live/public/app.js
/usr/bin/env node --test \
  live/core.test.mjs \
  live/config.test.mjs \
  live/rolling-summary.test.mjs \
  live/turn-lifecycle.test.mjs \
  live/rolling-integration.test.mjs

if /usr/bin/env rg -n \
  -e '"browser_use_full_cdp_access"|"code_mode_host"|"skill_search"' \
  live/bridge.mjs
then
  print -u2 "Removed Codex feature flags must not be passed to app-server."
  exit 1
fi

/usr/bin/swift build -c release
/usr/bin/plutil -lint Resources/Info.plist
/bin/sh -n \
  scripts/build-app.sh \
  scripts/install-app.sh \
  scripts/run-app.sh
/bin/zsh -n scripts/validate.sh scripts/export-source.sh

"$workspace/scripts/build-app.sh"
/usr/bin/plutil -lint "$app_path/Contents/Info.plist"
/usr/bin/codesign --verify --deep --strict "$app_path"

test -f "$app_path/Contents/Resources/live/bridge.mjs"
test -f "$app_path/Contents/Resources/live/config.mjs"
test -f "$app_path/Contents/Resources/live/core.mjs"
test -f "$app_path/Contents/Resources/live/rolling-summary.mjs"
test -f "$app_path/Contents/Resources/live/turn-lifecycle.mjs"
test -f "$app_path/Contents/Resources/live/public/app.js"
test -f "$app_path/Contents/Resources/live/public/orb.png"
test -f "$app_path/Contents/Resources/AppIcon.icns"

set +e
protected_install_output=$(
  CODEX_SPEAKING_INSTALL_ROOT="/Applications" \
    "$workspace/scripts/install-app.sh" --from-current-build 2>&1
)
protected_install_status=$?
relative_install_output=$(
  CODEX_SPEAKING_INSTALL_ROOT="relative-applications" \
    "$workspace/scripts/install-app.sh" --from-current-build 2>&1
)
relative_install_status=$?
set -e
[[ "$protected_install_status" -eq 1 ]]
[[ "$protected_install_output" == \
  *"Refusing protected installation root"* ]]
[[ "$relative_install_status" -eq 1 ]]
[[ "$relative_install_output" == \
  *"Refusing unsafe installation root"* ]]

install_validation_root=$(
  /usr/bin/mktemp -d /tmp/codex-speaking-install-validation.XXXXXX
)
installed_app=$(
  CODEX_SPEAKING_INSTALL_ROOT="$install_validation_root" \
    "$workspace/scripts/install-app.sh" --from-current-build
)
[[ "$installed_app" == \
  "$install_validation_root/Codex Speaking Companion.app" ]]
/usr/bin/codesign --verify --deep --strict "$installed_app"
[[ "$(
  /usr/bin/plutil -extract CFBundleIdentifier raw \
    "$installed_app/Contents/Info.plist"
)" == "dev.codex-speaking-companion.app" ]]
source_bundle_version=$(
  /usr/bin/plutil -extract CFBundleVersion raw \
    "$app_path/Contents/Info.plist"
)
installed_bundle_version=$(
  /usr/bin/plutil -extract CFBundleVersion raw \
    "$installed_app/Contents/Info.plist"
)
[[ "$installed_bundle_version" -eq \
  "$((source_bundle_version + 100))" ]]
/usr/bin/diff -qr \
  "$app_path/Contents/Resources" \
  "$installed_app/Contents/Resources"

reinstalled_app=$(
  CODEX_SPEAKING_INSTALL_ROOT="$install_validation_root" \
    "$workspace/scripts/install-app.sh" --from-current-build
)
[[ "$reinstalled_app" == "$installed_app" ]]
/usr/bin/codesign --verify --deep --strict "$reinstalled_app"
/usr/bin/diff -qr \
  "$app_path/Contents/Resources" \
  "$reinstalled_app/Contents/Resources"
install_leftover_count=$(
  /usr/bin/find "$install_validation_root" -maxdepth 1 \
    -name '.codex-speaking-companion-*' -print \
  | /usr/bin/wc -l \
  | /usr/bin/tr -d ' '
)
[[ "$install_leftover_count" -eq 0 ]]

install_lock="$install_validation_root/.codex-speaking-companion-install.lock"
/bin/mkdir "$install_lock"
set +e
locked_install_output=$(
  CODEX_SPEAKING_INSTALL_ROOT="$install_validation_root" \
    "$workspace/scripts/install-app.sh" --from-current-build 2>&1
)
locked_install_status=$?
set -e
/bin/rmdir "$install_lock"
[[ "$locked_install_status" -eq 73 ]]
[[ "$locked_install_output" == \
  *"Another Codex Speaking Companion installation is in progress."* ]]

validation_data=$(mktemp -d /tmp/codex-speaking-public-validation.XXXXXX)
dry_run=$(
  CODEX_SPEAKING_DATA_DIR="$validation_data" \
    /usr/bin/env node live/bridge.mjs \
      --embedded \
      --validation-mode \
      --dry-run
)
[[ "$dry_run" == *'"firstLaunchWillCreateTask": true'* ]]
[[ "$dry_run" == *'"fixedTaskSha256": null'* ]]
[[ "$dry_run" == *'"taskBindingPersistence": "after_confirmed_summary"'* ]]
[[ "$dry_run" == *'"present": false'* ]]
[[ "$dry_run" == *'"rawAudioStorage": false'* ]]
[[ "$dry_run" == *'"persistence": "memory_only"'* ]]
[[ "$dry_run" == *'"failureMode": "full_transcript_fallback"'* ]]
[[ "$dry_run" == *'"timeoutState": "summary_retryable_after_safe_turn_termination"'* ]]
test ! -e "$validation_data/config.json"
test ! -e "$validation_data/pending-task-binding.json"

personal_pattern='/Users/(?!example(?:/|$))[^/]+/|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|com[.]yi[.]|/Applications/ChatGPT[.]app/Contents/Resources/codex'
secret_pattern='-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,}'
if /usr/bin/env rg --pcre2 -n --hidden \
  --glob '!.git/**' \
  --glob '!.build/**' \
  --glob '!build/**' \
  --glob '!scripts/validate.sh' \
  -e "$personal_pattern" .
then
  print -u2 "Personal path or fixed identity found in the public tree."
  exit 1
fi
if /usr/bin/env rg -n --hidden \
  --glob '!.git/**' \
  --glob '!.build/**' \
  --glob '!build/**' \
  -e "$secret_pattern" .
then
  print -u2 "Potential credential found in the public tree."
  exit 1
fi

for forbidden in \
  backups \
  outputs \
  runtime \
  diagnostics \
  .DS_Store \
  config.json \
  pending-task-binding.json \
  live-learning-state.json
do
  test ! -e "$workspace/$forbidden"
done

if [[ -d .git ]]; then
  /usr/bin/git check-ignore -q pending-task-binding.json
  /usr/bin/git diff --check
fi

print "Public source validation passed without microphone, realtime, or Codex task writes."
