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
usage: export_namespace.sh --ucm UCM --codebase DB|SLICE.usync --namespace NS [--namespace NS ...] --out OUT.u
                           [--project PROJECT] [--branch BRANCH]
EOF
  exit 2
}

UCM="ucm"
DB=""
OUT=""
PROJECT=""
BRANCH="main"
NAMESPACES=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ucm) UCM="$2"; shift 2 ;;
    --codebase) DB="$2"; shift 2 ;;
    --namespace) NAMESPACES+=("$2"); shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    *) usage ;;
  esac
done

[[ -n "${DB}" && -n "${OUT}" && "${#NAMESPACES[@]}" -gt 0 ]] || usage

[[ "${UCM}" != */* ]] || UCM="$(abs_path "${UCM}")"  # We cd below.
OUT_ABS="$(abs_path "${OUT}")"
DB_ABS="$(abs_path "${DB}")"
make_work export
open_codebase "${DB_ABS}" "${WORK}/codebase"

{
  context_commands
  printf 'edit.namespace %s\n' "${NAMESPACES[*]}"
  printf 'quit\n'
} > "${WORK}/export.commands"

# edit.namespace writes scratch.u into the current directory.
mkdir -p "${WORK}/out"
(cd "${WORK}/out" && run_ucm "${WORK}/codebase" "${WORK}/export.commands" "${WORK}/export.output")

if [[ ! -s "${WORK}/out/scratch.u" ]]; then
  cat "${WORK}/export.output" >&2
  die "export produced no definitions for: ${NAMESPACES[*]}"
fi

mkdir -p "$(dirname "${OUT_ABS}")"
cp "${WORK}/out/scratch.u" "${OUT_ABS}"
