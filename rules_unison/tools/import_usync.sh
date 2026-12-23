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
usage: import_usync.sh --ucm UCM --slice SLICE.usync --out OUT.sqlite3
EOF
  exit 2
}

UCM="ucm"
SLICE=""
OUT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ucm) UCM="$2"; shift 2 ;;
    --slice) SLICE="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    *) usage ;;
  esac
done

[[ "${SLICE}" == *.usync && -n "${OUT}" ]] || usage

make_work import
open_codebase "${SLICE}" "${WORK}/codebase"

DB="${WORK}/codebase/.unison/v2/unison.sqlite3"
[[ -f "${DB}" ]] || DB="${WORK}/codebase/v2/unison.sqlite3"
[[ -s "${DB}" ]] || die "no codebase was created from ${SLICE}"
[[ ! -s "${DB}-wal" ]] || die "UCM left the codebase open"
mkdir -p "$(dirname "${OUT}")"
cp "${DB}" "${OUT}"
