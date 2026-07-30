#!/bin/zsh
set -euo pipefail

script_dir=${0:A:h}
workspace=${script_dir:h}
archive_dir="$workspace/dist"
archive_path="$archive_dir/codex-speaking-companion-source.tar.gz"

cd "$workspace"
if ! /usr/bin/git rev-parse --verify HEAD >/dev/null 2>&1; then
  print -u2 "Create the first local commit before exporting source."
  exit 2
fi
if [[ -n "$(/usr/bin/git status --porcelain --untracked-files=all)" ]]; then
  print -u2 "Refusing to export a dirty source tree."
  exit 3
fi

install -d "$archive_dir"
/usr/bin/git archive \
  --format=tar.gz \
  --prefix=codex-speaking-companion/ \
  --output="$archive_path" \
  HEAD
/usr/bin/shasum -a 256 "$archive_path"
