# Sourced by run.sh and swap.sh, so that a swap gives the same settings as a restart.

# Sets the SUSWA_ variables of a file that aren't set yet.
defaults() {
  local name value
  while IFS='=' read -r name value || [[ -n "$name" ]]; do
    if [[ "$name" == SUSWA_* && -z "${!name:-}" ]]; then export "$name=$value"; fi
  done < "$1"
}

# load_settings <env file of the model>: the environment wins over this machine's
# own settings, such as who may reach the service over Tailscale, and those win
# over the model's env file.
load_settings() {
  local local_env="${SUSWA_STATE:-$HOME/.local/state/suswa}/service.env"
  if [[ -f "$local_env" ]]; then defaults "$local_env"; fi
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
