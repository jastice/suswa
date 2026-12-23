#!/usr/bin/env bash
# Serves Muse Glimmer 1.5 from the pinned weights, for //:serve.
# Usage: glimmer_server.sh <model file> <config file> [muse-inference arguments]
set -euo pipefail
eval "home=~$(id -un)" # Bazel tests have another HOME
PATH="$PATH:$home/.local/bin"
command -v muse-inference > /dev/null || { echo "muse-inference is not installed" >&2; exit 1; }
model="$PWD/$1"
config="$PWD/$2"
shift 2
exec muse-inference serve --config "$config" --model "$model" "$@"
