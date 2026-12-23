#!/usr/bin/env bash
# Starts the local service with its web page: bazel run //:serve
# Usage: run.sh <service> <env file> <model server> [arguments for the model server]
# Settings come from the environment (CONTRACT-4L.md); the model ones default to
# the env file, and the key to the one in oMLX's settings. The service starts the
# model server when it's needed, unless SUSWA_MODEL_URL names a running one.
set -euo pipefail
service="$PWD/$1"
model_env="$PWD/$2"
shift 2
here="$PWD"
export RUNFILES_DIR="${RUNFILES_DIR:-$(dirname "$PWD")}" # where the service's launcher looks for its files
[[ -f "$model_env" ]] || { echo "no $model_env" >&2; exit 1; }
. "$here/local/settings.sh"
load_settings "$model_env"
model_server "$@"
codebase
if [[ -z "${SUSWA_MODEL_KEY:-}" ]]; then
  SUSWA_MODEL_KEY="$(python3 -I -c 'import json, os
print(json.load(open(os.path.expanduser("~/.omlx/settings.json")))["auth"]["api_key"] or "none")')"
  export SUSWA_MODEL_KEY
fi
export SUSWA_STATE="${SUSWA_STATE:-$HOME/.local/state/suswa}"
export SUSWA_WEB="${SUSWA_WEB:-$here/web}"
if [[ ! -e "$SUSWA_STATE" && "$SUSWA_STATE" == "$HOME/.local/state/suswa" && -e "$HOME/.local/state/agentmem" ]]; then
  echo "The state is still in ~/.local/state/agentmem, from before the rename. Stop the old service, then run:" >&2
  echo "  mv ~/.local/state/agentmem ~/.local/state/suswa" >&2
  exit 1
fi
mkdir -p "$SUSWA_STATE"
# On power, the Mac stays awake with the lid closed for as long as the service
# runs.
caffeinate -s -w $$ </dev/null >/dev/null 2>&1 &
# The service has a process group of its own, so that a signal to this script
# stops all of it: UCM's launcher doesn't pass signals on.
set -m
"$service" </dev/null &
child=$!
set +m
trap 'kill -TERM -- "-$child" 2>/dev/null' INT TERM HUP
while :; do
  code=0
  wait "$child" || code=$?
  kill -0 "$child" 2>/dev/null || exit "$code"
done
