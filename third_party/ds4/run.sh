#!/usr/bin/env bash
# Runs a ds4 program on a model file. Later arguments win.
# Usage: run.sh <program> <model file> [ds4 arguments], see BUILD.bazel
set -euo pipefail
program="$PWD/$1"
defaults=(-m "$PWD/$2")
shift 2
if [[ "$program" == */ds4-server ]]; then
  # The saved prompts hold the conversations' text, so only the user may read them.
  cache="${DS4_KV_DIR:-$HOME/.cache/ds4/kv-nano}"
  mkdir -p "$cache"
  chmod 700 "$cache"
  # No --mtp: at this commit, a reply that ends on a wrong guess makes the server
  # read the whole prompt again before it finishes (43 s at 14,000 tokens with SSD
  # streaming).
  defaults+=(--port 8001 --ctx 320000 --kv-disk-dir "$cache" --kv-disk-space-mb 32768)
elif [[ "$program" == */ds4 ]]; then
  defaults+=(--mtp --ctx 32768)
fi
cd "$(dirname "$program")/.." # where metal/ is
exec "$program" "${defaults[@]}" "$@"
