#!/usr/bin/env bash
# Tests merge-codebase.sh with the pinned UCM: a clean cross-project merge, a
# new project, a library that one side replaced, and a name conflict that must
# leave "ours" untouched.
#
# It uses a small codebase of its own. The repository's is large enough that the
# merges below take minutes with it, and it grows.
set -euo pipefail

RUNFILES="${RUNFILES_DIR:-$0.runfiles}"
UCM="$(cd "${RUNFILES}/_main/rules_unison" && pwd)/ucm"
DRIVER="${RUNFILES}/_main/tools/git/merge-codebase.sh"
export UCM

T="$(mktemp -d "${TEST_TMPDIR:-/tmp}/merge-test.XXXXXX")"
mkdir -p "${T}/home"

codebase() {  # codebase NAME: fresh copy of the base codebase
  cp -R "${T}/base" "${T}/$1"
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

# The base: the project that the tests change, and one that stays as it is.
printf 'project.create-empty suswa\nswitch suswa/main\nbuiltins.mergeio lib.builtins\nproject.create-empty other\nquit\n' \
  | (cd "${T}" && HOME="${T}/home" "${UCM}" --codebase-create "${T}/base" --no-file-watch) > "${T}/base.log" 2>&1
add base suswa 'merge.base : Nat\nmerge.base = 0\n'
grep -q 'merge.base = 0' <<< "$(printf 'view merge.base\nquit\n' | ucm base -p suswa/main)" \
  || fail "no base codebase: $(cat "${T}/base.log")"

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

# One side replaces a library under the same name: UCM keeps both versions, and the
# driver reports it once, not again in later merges.
library() {  # library NAME VALUE: install a version of the library `mergelib` in suswa
  # Without a signature: the new project has no base library, so no name `Nat`.
  printf 'mergelib.version = %s\n' "$2" > "${T}/lib.u"
  printf 'load %s\nupdate\nswitch suswa/main\nlib.install.local mergelib/main mergelib_new\ndelete.namespace.force lib.mergelib\nmove.namespace lib.mergelib_new lib.mergelib\nls lib\nquit\n' \
    "${T}/lib.u" | ucm "$1" -p mergelib/main > "${T}/library.log"
  grep -qE ' mergelib\. ' "${T}/library.log" || fail "library not installed: $(cat "${T}/library.log")"
}
rm -rf "${T}/ours" "${T}/theirs"
codebase ours
printf 'project.create-empty mergelib\nquit\n' | ucm ours > /dev/null
library ours 1
cp -R "${T}/ours" "${T}/theirs"
library ours 2
add theirs suswa 'merge.fromTheirs : Nat\nmerge.fromTheirs = 2\n'
"${DRIVER}" "$(db ours)" "$(db theirs)" 2> "${T}/library-merge.log" || fail "library merge exited $?"
grep -q 'suswa now has two versions of the library mergelib:' "${T}/library-merge.log" \
  || fail "two versions not reported: $(cat "${T}/library-merge.log")"
# The two sides as reported, checked against the values.
out="$(printf 'view lib.mergelib__0.mergelib.version\nview lib.mergelib__1.mergelib.version\nquit\n' | ucm ours -p suswa/main)"
values="$(sed -nE 's/.*version = ([0-9]+)$/\1/p' <<< "${out}" | tr '\n' ' ')"
case "${values}" in
  "1 2 ") sides='mergelib__0 is from "theirs", mergelib__1 from "ours"' ;;
  "2 1 ") sides='mergelib__0 is from "ours", mergelib__1 from "theirs"' ;;
  *) fail "expected versions 1 and 2: ${out}" ;;
esac
grep -qF "${sides}" "${T}/library-merge.log" || fail "wrong sides, expected ${sides}: $(cat "${T}/library-merge.log")"
add theirs suswa 'merge.later : Nat\nmerge.later = 3\n'
"${DRIVER}" "$(db ours)" "$(db theirs)" 2> "${T}/later-merge.log" || fail "later merge exited $?"
grep -q 'merged project suswa' "${T}/later-merge.log" || fail "$(cat "${T}/later-merge.log")"
! grep -q 'two versions' "${T}/later-merge.log" || fail "reported again: $(cat "${T}/later-merge.log")"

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
