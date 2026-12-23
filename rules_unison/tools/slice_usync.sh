#!/usr/bin/env bash
set -euo pipefail

# Locate common.sh: next to this script (source tree), under tools/ (runfiles
# tree), or in this tool's own runfiles (Bazel action).
for _common in "$(dirname "$0")/common.sh" "$(dirname "$0")/tools/common.sh" "$0".runfiles/*/rules_unison/tools/common.sh; do
  [[ -f "${_common}" ]] && { source "${_common}"; break; }
done
declare -F die > /dev/null || { printf 'rules_unison: common.sh not found from %s\n' "$0" >&2; exit 1; }

usage() {
  cat >&2 <<'EOF'
usage: slice_usync.sh --ucm UCM --codebase DB|SLICE.usync [--roots-file FILE] --out OUT
                      [--strategy closure|branch] [--project PROJECT] [--branch BRANCH]
EOF
  exit 2
}

UCM="ucm"
DB=""
ROOTS_FILE=""
OUT=""
STRATEGY="closure"
PROJECT=""
BRANCH="main"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ucm) UCM="$2"; shift 2 ;;
    --codebase) DB="$2"; shift 2 ;;
    --roots-file) ROOTS_FILE="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --strategy) STRATEGY="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    *) usage ;;
  esac
done

[[ -n "${DB}" && -n "${OUT}" ]] || usage
[[ "${STRATEGY}" == "branch" || -n "${ROOTS_FILE}" ]] || usage

resolve_term_hash() {
  local root="$1"
  {
    context_commands
    printf 'names %s\n' "${root}"
    printf 'quit\n'
  } > "${WORK}/names.commands"

  run_ucm "${CODEBASE}" "${WORK}/names.commands" "${WORK}/names.output"

  local hash
  hash="$(grep -Eo '#[a-z0-9]+' "${WORK}/names.output" | head -n 1 || true)"
  if [[ -z "${hash}" ]]; then
    cat "${WORK}/names.output" >&2
    die "could not resolve term hash for ${root}"
  fi
  printf '%s\n' "${hash}"
}

OUT_ABS="$(abs_path "${OUT}")"
make_work slice
mkdir -p "$(dirname "${OUT_ABS}")"
open_codebase "${DB}" "${WORK}/codebase"

COMMANDS="${WORK}/sync.commands"
case "${STRATEGY}" in
  branch)
    {
      context_commands
      printf 'sync.to-file %s\n' "${OUT_ABS}"
      printf 'quit\n'
    } > "${COMMANDS}"
    ;;
  closure)
    {
      context_commands
      printf 'branch.empty /rules_unison_slice\n'
      printf 'switch /rules_unison_slice\n'
      while IFS= read -r root || [[ -n "${root}" ]]; do
        [[ -n "${root}" ]] || continue
        hash="$(resolve_term_hash "${root}")"
        printf 'alias.term %s %s\n' "${hash}" "${root}"
      done < "${ROOTS_FILE}"
      printf 'sync.to-file %s\n' "${OUT_ABS}"
      printf 'quit\n'
    } > "${COMMANDS}"
    ;;
  *)
    printf 'rules_unison: unknown slice strategy: %s\n' "${STRATEGY}" >&2
    exit 2
    ;;
esac
run_ucm "${CODEBASE}" "${COMMANDS}" "${WORK}/sync.output"

if [[ ! -s "${OUT_ABS}" ]]; then
  cat "${WORK}/sync.output" >&2
  die "slice output was not created: ${OUT_ABS}"
fi
