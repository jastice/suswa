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
that the same names are there, that the types have the same hashes and that the
tests pass.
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

# The names under NAMESPACE, types with their hashes. A repeated doc is printed
# once, so docs don't count.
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
      if (index(name, ns ".") != 1 || name ~ /\.doc$/) next
      n = split($0, part, ",")
      if (part[n - 1] == "Type") print "type " name " " part[n]
      else print "term " name
    }' "${WORK}/$1.output" | sort -u > "${WORK}/$1.names"
  [[ -s "${WORK}/$1.names" ]] || die "no names under ${NAMESPACE}"
}

names before
awk -v ns="${NAMESPACE}" -f "$(dirname "${_common}")/aliases.awk" "${WORK}/before.output" > "${WORK}/aliases"
ucm dealias "$(cat "${WORK}/aliases")"
names expected

# `unique[` doesn't parse after a doc, so the declarations of all files go first.
awk -v decls="${WORK}/decls.u" -v rest="${WORK}/rest.u" '
  FNR == 1 { decl = 0 }
  /^[^ \t]/ { decl = /^unique\[/ }
  decl { print > decls; next }
  { print > rest }' "${EXPORT}"/*.u
cat "${WORK}/decls.u" "${WORK}/rest.u" > "${WORK}/all.u"

# A `termLink` to a term in the same file doesn't resolve. So add everything
# with stand-in links first, then update the definitions that have one.
awk -v stand_in="${WORK}/stand-in.u" -v linked="${WORK}/linked.u" '
  FNR == 1 { depth = 0; name = "" }
  {
    # Braces count only inside a doc block: code closes records with `}}` too.
    code = (depth == 0 && $0 !~ /^([^ ]+\.doc = )?\{\{/)
    if (!code) {
      text = $0; gsub(/`[^`]*`/, "", text)
      depth += gsub(/\{\{/, "", text) - gsub(/\}\}/, "", text)
    }
    if (code && /^[^ \t]/) name = $1
  }
  NR == FNR { if (code && /termLink [A-Za-z_]/) has[name] = 1; next }
  {
    if (code && (name in has)) print > linked
    if (code) gsub(/termLink [A-Za-z_][A-Za-z0-9_.]*/, "termLink Nat.increment")
    print > stand_in
  }' "${WORK}/all.u" "${WORK}/all.u"

steps=("delete.namespace.force ${NAMESPACE}" "load ${WORK}/stand-in.u" add)
[[ ! -s "${WORK}/linked.u" ]] || steps+=("load ${WORK}/linked.u" update)
ucm load "${steps[@]}" \
  "test ${NAMESPACE}"
if grep -qE "❓|❗|✗|I couldn't|I don't know how to|Sorry, I wasn" "${WORK}/load.output"; then
  cat "${WORK}/load.output" >&2
  die "the export of ${NAMESPACE} does not load back cleanly"
fi

names rebuilt
diff -u "${WORK}/expected.names" "${WORK}/rebuilt.names" || die "the rebuilt ${NAMESPACE} has different names"
printf 'rules_unison: %s loads back from its export\n' "${NAMESPACE}"
