#!/usr/bin/env bash
# Adds, lists and removes the passkeys that may sign in to the local service:
#   bazel run //:passkey -- add [name of the device] | list | remove <ID>
# Usage: passkey.sh <program> [arguments]
set -euo pipefail
program="$PWD/$1"
shift
case "${1:-}" in
  add | list | remove) ;;
  *)
    echo "usage: bazel run //:passkey -- add [name of the device] | list | remove <ID>" >&2
    exit 2
    ;;
esac
export RUNFILES_DIR="${RUNFILES_DIR:-$(dirname "$PWD")}" # where the program's launcher looks for its files
. "$PWD/local/settings.sh"
machine_settings
export SUSWA_STATE="${SUSWA_STATE:-$HOME/.local/state/suswa}"
exec "$program" "$@"
