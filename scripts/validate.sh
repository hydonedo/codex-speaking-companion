#!/bin/zsh
set -euo pipefail

script_dir=${0:A:h}
workspace=${script_dir:h}
app_path="$workspace/build/Codex Speaking Companion.app"

cd "$workspace"

/usr/bin/env node --check live/bridge.mjs
/usr/bin/env node --check live/config.mjs
/usr/bin/env node --check live/core.mjs
/usr/bin/env node --check live/public/app.js
/usr/bin/env node --test live/core.test.mjs live/config.test.mjs

if /usr/bin/env rg -n \
  -e '"browser_use_full_cdp_access"|"code_mode_host"|"skill_search"' \
  live/bridge.mjs
then
  print -u2 "Removed Codex feature flags must not be passed to app-server."
  exit 1
fi

/usr/bin/swift build -c release
/usr/bin/plutil -lint Resources/Info.plist
/bin/sh -n scripts/build-app.sh scripts/run-app.sh
/bin/zsh -n scripts/validate.sh scripts/export-source.sh

"$workspace/scripts/build-app.sh"
/usr/bin/plutil -lint "$app_path/Contents/Info.plist"
/usr/bin/codesign --verify --deep --strict "$app_path"

test -f "$app_path/Contents/Resources/live/bridge.mjs"
test -f "$app_path/Contents/Resources/live/config.mjs"
test -f "$app_path/Contents/Resources/live/core.mjs"
test -f "$app_path/Contents/Resources/live/public/app.js"
test -f "$app_path/Contents/Resources/live/public/orb.png"
test -f "$app_path/Contents/Resources/AppIcon.icns"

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
