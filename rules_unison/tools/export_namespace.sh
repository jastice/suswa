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
usage: export_namespace.sh --ucm UCM --codebase DB|SLICE.usync --namespace NS --out DIR
                           [--project PROJECT] [--branch BRANCH]

Writes DIR/CHILD.u for each child namespace NS.CHILD, and the definitions that
sit directly in NS to DIR/<last segment of NS>.u.
EOF
  exit 2
}

UCM="ucm"
DB=""
OUT=""
PROJECT=""
BRANCH="main"
NAMESPACE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ucm) UCM="$2"; shift 2 ;;
    --codebase) DB="$2"; shift 2 ;;
    --namespace) NAMESPACE="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    *) usage ;;
  esac
done

[[ -n "${DB}" && -n "${OUT}" && -n "${NAMESPACE}" ]] || usage

[[ "${UCM}" != */* ]] || UCM="$(abs_path "${UCM}")"  # We cd below.
OUT_ABS="$(abs_path "${OUT}")"
DB_ABS="$(abs_path "${DB}")"
make_work export
open_codebase "${DB_ABS}" "${WORK}/codebase"

# Leave one name per definition in the copy, see aliases.awk.
TOOLS="$(dirname "${_common}")"
{
  context_commands
  printf 'debug.dump-namespace-simple\nquit\n'
} > "${WORK}/dump.commands"
run_ucm "${WORK}/codebase" "${WORK}/dump.commands" "${WORK}/dump.output"
strip_output < "${WORK}/dump.output" \
  | awk -v ns="${NAMESPACE}" -f "${TOOLS}/aliases.awk" > "${WORK}/aliases"
{
  context_commands
  cat "${WORK}/aliases"
  printf 'ls %s\n' "${NAMESPACE}"
  printf 'quit\n'
} > "${WORK}/ls.commands"
run_ucm "${WORK}/codebase" "${WORK}/ls.commands" "${WORK}/ls.output"
# Numbered entries: `name.` is a namespace, `name` a term or type.
strip_output < "${WORK}/ls.output" \
  | awk '/^[[:space:]]*[0-9]+\.[[:space:]]/ { print $2 }' > "${WORK}/entries"

# export_file FILE COMMAND: write what `edit` COMMAND prints to DIR/FILE.u.
# Each file gets its own UCM run, since `edit` adds to an existing scratch.u.
export_file() {
  local dir="${WORK}/files/$1"
  [[ ! -e "${WORK}/printed/$1.u" ]] || die "two exports would be named $1.u"
  mkdir -p "${dir}"
  {
    context_commands
    printf '%s\n' "$2"
    printf 'quit\n'
  } > "${dir}/commands"
  (cd "${dir}" && run_ucm "${WORK}/codebase" "${dir}/commands" "${dir}/output")
  if [[ ! -s "${dir}/scratch.u" ]]; then
    cat "${dir}/output" >&2
    die "export produced no definitions for: $2"
  fi
  cp "${dir}/scratch.u" "${WORK}/printed/$1.u"
}

mkdir -p "${OUT_ABS}" "${WORK}/printed"
direct=()
while IFS= read -r entry; do
  if [[ "${entry}" == *. ]]; then
    export_file "${entry%.}" "edit.namespace ${NAMESPACE}.${entry%.}"
  else
    direct+=("${NAMESPACE}.${entry}")
  fi
done < "${WORK}/entries"
if [[ "${#direct[@]}" -gt 0 ]]; then
  export_file "${NAMESPACE##*.}" "edit ${direct[*]}"
fi

compgen -G "${WORK}/printed/*.u" > /dev/null || {
  cat "${WORK}/ls.output" >&2
  die "export produced no definitions for: ${NAMESPACE}"
}
awk -v ns="${NAMESPACE}" -v out="${OUT_ABS}" -f "${TOOLS}/loadable.awk" \
  phase=1 "${WORK}/printed/"*.u phase=2 "${WORK}/printed/"*.u
