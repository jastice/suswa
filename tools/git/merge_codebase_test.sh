#!/usr/bin/env bash
# Tests merge-codebase.sh with the pinned UCM: a clean cross-project merge, a
# new project, and a name conflict that must leave "ours" untouched.
set -euo pipefail

RUNFILES="${RUNFILES_DIR:-$0.runfiles}"
UCM="$(cd "${RUNFILES}/_main/rules_unison" && pwd)/ucm"
DRIVER="${RUNFILES}/_main/tools/git/merge-codebase.sh"
BASE_DB="${RUNFILES}/_main/codebase/.unison/v2/unison.sqlite3"
export UCM

T="$(mktemp -d "${TEST_TMPDIR:-/tmp}/merge-test.XXXXXX")"
mkdir -p "${T}/home"

codebase() {  # codebase NAME: fresh copy of the repo codebase
  mkdir -p "${T}/$1/.unison/v2"
  cp "${BASE_DB}" "${T}/$1/.unison/v2/unison.sqlite3"
  chmod u+w "${T}/$1/.unison/v2/unison.sqlite3"
}
ucm() {  # ucm NAME [ARGS...] < commands
  local name="$1"
  shift
  (cd "${T}" && HOME="${T}/home" "${UCM}" --codebase "${T}/${name}" --no-file-watch "$@" 2>&1) \
    | sed $'s/\x1b\\[[0-9;]*m//g'
}
add() {  # add NAME PROJECT SOURCE [EXTRA_COMMANDS]
  printf '%b' "$3" > "${T}/add.u"
  printf 'load %s\nadd\n%bquit\n' "${T}/add.u" "${4:-}" | ucm "$1" -p "$2/main" > /dev/null
}
db() { printf '%s/%s/.unison/v2/unison.sqlite3' "${T}" "$1"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

# Clean merge of one project, plus a project that only exists in theirs.
codebase ours
codebase theirs
add ours suswa 'merge.fromOurs : Nat\nmerge.fromOurs = 1\n'
add theirs suswa 'merge.fromTheirs : Nat\nmerge.fromTheirs = 2\n' 'project.create-empty third\n'
"${DRIVER}" "$(db ours)" "$(db theirs)" || fail "clean merge exited $?"
out="$(printf 'projects\nswitch suswa/main\nview merge.fromTheirs\nview merge.fromOurs\nbranches\nquit\n' | ucm ours)"
grep -q 'merge.fromTheirs = 2' <<< "${out}" || fail "theirs change missing: ${out}"
grep -q 'merge.fromOurs = 1' <<< "${out}" || fail "ours change missing: ${out}"
grep -qE '^ +[0-9]+\. third$' <<< "${out}" || fail "new project missing: ${out}"
! grep -q 'incoming' <<< "${out}" || fail "temporary branch left behind: ${out}"

# Conflict: both sides change the same name.
rm -rf "${T}/ours" "${T}/theirs"
codebase ours
codebase theirs
add ours suswa 'merge.shared : Nat\nmerge.shared = 10\n'
add theirs suswa 'merge.shared : Nat\nmerge.shared = 20\n'
cp "$(db ours)" "${T}/before.sqlite3"
if "${DRIVER}" "$(db ours)" "$(db theirs)" 2> "${T}/conflict.log"; then
  fail "conflict was not reported"
fi
grep -q 'name conflicts in: suswa' "${T}/conflict.log" || fail "$(cat "${T}/conflict.log")"
cmp -s "$(db ours)" "${T}/before.sqlite3" || fail "ours was modified on conflict"

echo "merge driver tests passed"
