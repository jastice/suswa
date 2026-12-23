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
usage: run_tests.sh --ucm UCM --codebase DB|SLICE.usync --terms-file FILE [--project PROJECT] [--branch BRANCH]
EOF
  exit 2
}

UCM="ucm"
DB=""
TERMS_FILE=""
PROJECT=""
BRANCH="main"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ucm) UCM="$2"; shift 2 ;;
    --codebase) DB="$2"; shift 2 ;;
    --terms-file) TERMS_FILE="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    *) usage ;;
  esac
done

[[ -n "${DB}" && -n "${TERMS_FILE}" ]] || usage

make_work test
open_codebase "${DB}" "${WORK}/codebase"

COMMANDS="${WORK}/test.commands"
{
  context_commands
  emitted=0
  while IFS= read -r raw || [[ -n "${raw}" ]]; do
    scope="$(printf '%s' "${raw}" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//')"
    [[ -n "${scope}" ]] || continue
    [[ "${scope}" != \#* ]] || continue
    if [[ "${scope}" == *".**" ]]; then
      scope="${scope%.**}"
    fi
    if [[ "${scope}" == "**" ]]; then
      scope=""
    fi
    if [[ "${scope}" == *"*"* || "${scope}" == *"?"* ]]; then
      printf 'rules_unison: unsupported test scope glob in v0: %s\n' "${raw}" >&2
      exit 2
    fi
    if [[ -n "${scope}" ]]; then
      printf 'test %s\n' "${scope}"
    else
      printf 'test\n'
    fi
    emitted=1
  done < "${TERMS_FILE}"
  if [[ "${emitted}" -eq 0 ]]; then
    printf 'test\n'
  fi
  printf 'quit\n'
} > "${COMMANDS}"

status=0
run_ucm "${CODEBASE}" "${COMMANDS}" "${WORK}/test.output" || status=$?

cat "${WORK}/test.output"
if [[ "${status}" -ne 0 ]]; then
  exit "${status}"
fi

if grep -E "I don't know how to|Sorry, I wasn|I couldn't find|❌|FAILED" "${WORK}/test.output" > /dev/null; then
  exit 1
fi
