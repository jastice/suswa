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
usage: compile_usync.sh --ucm UCM --slice SLICE.usync --main MAIN --out OUT.uc
EOF
  exit 2
}

UCM="ucm"
SLICE=""
MAIN=""
OUT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ucm) UCM="$2"; shift 2 ;;
    --slice) SLICE="$2"; shift 2 ;;
    --main) MAIN="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    *) usage ;;
  esac
done

[[ -n "${SLICE}" && -n "${MAIN}" && "${OUT}" == *.uc ]] || usage

SLICE_ABS="$(abs_path "${SLICE}")"
OUT_ABS="$(abs_path "${OUT}")"
make_work compile
mkdir -p "$(dirname "${OUT_ABS}")"

cat > "${WORK}/compile.commands" <<EOF
sync.from-file ${SLICE_ABS} /rules_unison_build
switch /rules_unison_build
compile ${MAIN} ${OUT_ABS%.uc}
quit
EOF

run_ucm_create "${WORK}/codebase" "${WORK}/compile.commands" "${WORK}/compile.output"

if [[ ! -s "${OUT_ABS}" ]]; then
  cat "${WORK}/compile.output" >&2
  die "compile output was not created: ${OUT_ABS}"
fi
