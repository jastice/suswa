#!/usr/bin/env bash
# Runs render_test.html in headless Chrome (bazel test //:web_render_test). CHROME names another browser binary.
set -euo pipefail
# The compiled scripts are only in Bazel's runfiles, so run this with `bazel test`.
cd web
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
profile="$(mktemp -d)"
trap 'rm -rf "$profile"' EXIT
page="$("$chrome" --headless --disable-gpu --no-first-run --use-mock-keychain --user-data-dir="$profile" \
  --virtual-time-budget=60000 --dump-dom "file://$PWD/render_test.html" 2>"$profile/err")" || { tail -20 "$profile/err"; exit 1; }
echo "$page" | sed -n '/<pre id="log">/,/<\/pre>/p'
grep -q '<pre id="log">PASSED' <<<"$page"
