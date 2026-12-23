#!/usr/bin/env bash
set -euo pipefail

# Locate common.sh: next to this script (source tree), under tools/ (runfiles
# tree), or in this tool's own runfiles (Bazel action).
for _common in "$(dirname "$0")/common.sh" "$(dirname "$0")/tools/common.sh" "$0".runfiles/*/rules_unison/tools/common.sh; do
  [[ -f "${_common}" ]] && { source "${_common}"; break; }
done
declare -F die > /dev/null || { printf 'rules_unison: common.sh not found from %s\n' "$0" >&2; exit 1; }

usage() {
  cat >&2 <<'USAGE'
usage: rebuild_test.sh --ucm UCM --codebase DB|SLICE.usync --namespace NS --export DIR
                       [--project PROJECT] [--branch BRANCH]

Deletes NS from a copy of the codebase, loads it back from DIR/*.u, and checks
that the same names are there and that its tests pass.
USAGE
  exit 2
}

UCM="ucm"
DB=""
NAMESPACE=""
EXPORT=""
PROJECT=""
BRANCH="main"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ucm) UCM="$2"; shift 2 ;;
    --codebase) DB="$2"; shift 2 ;;
    --namespace) NAMESPACE="$2"; shift 2 ;;
    --export) EXPORT="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    *) usage ;;
  esac
done

[[ -n "${DB}" && -n "${NAMESPACE}" && -d "${EXPORT}" ]] || usage

[[ "${UCM}" != */* ]] || UCM="$(abs_path "${UCM}")"
make_work rebuild
open_codebase "${DB}" "${WORK}/codebase"

# ucm NAME COMMAND...: run the commands on the copy, leaving NAME.output.
ucm() {
  local name="$1"
  shift
  { context_commands; printf '%s\n' "$@" quit; } > "${WORK}/${name}.commands"
  run_ucm "${WORK}/codebase" "${WORK}/${name}.commands" "${WORK}/${name}.raw"
  strip_output < "${WORK}/${name}.raw" > "${WORK}/${name}.output"
}

# The names under NAMESPACE. A repeated doc is printed once, so docs don't count.
names() {
  ucm "$1" debug.dump-namespace-simple
  awk -v ns="${NAMESPACE}" '
    /^Name Relative / {
      rest = $0; name = ""
      while (match(rest, /toUnescapedText = "([^"\\]|\\.)*"/)) {
        segment = substr(rest, RSTART + 19, RLENGTH - 20)
        name = (name == "") ? segment : segment "." name
        rest = substr(rest, RSTART + RLENGTH)
      }
      if (index(name, ns ".") == 1 && name !~ /\.doc$/) print name
    }' "${WORK}/$1.output" | sort -u > "${WORK}/$1.names"
  [[ -s "${WORK}/$1.names" ]] || die "no names under ${NAMESPACE}"
}

names before
awk -v ns="${NAMESPACE}" -f "$(dirname "${_common}")/aliases.awk" "${WORK}/before.output" > "${WORK}/aliases"
ucm dealias "$(cat "${WORK}/aliases")"
names expected

cat "${EXPORT}"/*.u > "${WORK}/all.u"
# A `termLink` to a term in the same file doesn't resolve. So add everything
# with a stand-in link first, then load the real text over it.
sed -E 's/termLink [A-Za-z_][A-Za-z0-9_.]*/termLink Nat.increment/g' "${WORK}/all.u" > "${WORK}/stand-in.u"

ucm load \
  "delete.namespace.force ${NAMESPACE}" \
  "load ${WORK}/stand-in.u" add \
  "load ${WORK}/all.u" update \
  "test ${NAMESPACE}"
if grep -qE "❓|❗|✗|I couldn't|I don't know how to|Sorry, I wasn" "${WORK}/load.output"; then
  cat "${WORK}/load.output" >&2
  die "the export of ${NAMESPACE} does not load back cleanly"
fi

names rebuilt
diff -u "${WORK}/expected.names" "${WORK}/rebuilt.names" || die "the rebuilt ${NAMESPACE} has different names"
printf 'rules_unison: %s loads back from its export\n' "${NAMESPACE}"
