# Sourced by run.sh, swap.sh and passkey.sh, so that a swap gives the same settings as a restart.

# Sets the SUSWA_ variables of a file that aren't set yet.
defaults() {
  local name value
  while IFS='=' read -r name value || [[ -n "$name" ]]; do
    if [[ "$name" == SUSWA_* && -z "${!name:-}" ]]; then export "$name=$value"; fi
  done < "$1"
}

# This machine's own settings, such as its Tailscale name. The environment wins over
# them.
machine_settings() {
  local local_env="${SUSWA_STATE:-$HOME/.local/state/suswa}/service.env"
  if [[ -f "$local_env" ]]; then defaults "$local_env"; fi
}

# load_settings <env file of the model>: this machine's settings win over it.
load_settings() {
  machine_settings
  defaults "$1"
}

# model_server <program> [arguments]: how to start the model, unless
# SUSWA_MODEL_URL names a server that runs. The paths are relative to this
# directory. The stamp changes when one of the files does.
model_server() {
  export SUSWA_MODEL_DIR="$PWD" SUSWA_MODEL_SERVER SUSWA_MODEL_STAMP
  SUSWA_MODEL_SERVER="$(printf '%s\n' "$@")"
  SUSWA_MODEL_STAMP="$(for f in "$@"; do if [[ -f "$f" ]]; then stat -L -f '%z %m' "$f"; fi; done | tr '\n' ' ')"
}

# codebase: what the agent's programs are compiled against. An empty
# SUSWA_CODEBASE in service.env turns running code off.
codebase() {
  export SUSWA_CODEBASE="${SUSWA_CODEBASE-$PWD/codebase/snapshot.sqlite3}"
}
