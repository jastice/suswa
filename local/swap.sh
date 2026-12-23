#!/usr/bin/env bash
# Loads this build, the settings as they are now and the model into the service
# that is running: bazel run //:swap
# Usage: swap.sh <swap program> <env file> <model server> [arguments for the model server]
# Pages that are open stay with the version they came from; new page loads get
# this one (CONTRACT-4L.md, "New versions").
set -euo pipefail
here="$PWD"
export RUNFILES_DIR="${RUNFILES_DIR:-$(dirname "$PWD")}" # where the program's launcher looks for its files
. "$here/local/settings.sh"
swap="$PWD/$1"
load_settings "$PWD/$2"
shift 2
model_server "$@"
codebase
export SUSWA_STATE="${SUSWA_STATE:-$HOME/.local/state/suswa}"
export SUSWA_WEB="${SUSWA_WEB:-$here/web}"
export SUSWA_MODEL_KEY=none # the running service has its own, and it's no part of a version
exec "$swap"
