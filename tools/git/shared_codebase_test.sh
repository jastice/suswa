#!/usr/bin/env bash
# Tests that only the main checkout commits the codebase, and that copy_shared.sh
# brings a worktree's copy up to it without losing work.
set -euo pipefail

RUNFILES="$(cd "${RUNFILES_DIR:-$0.runfiles}" && pwd)/_main"
DB="codebase/.unison/v2/unison.sqlite3"
T="$(cd "$(mktemp -d "${TEST_TMPDIR:-/tmp}/shared-test.XXXXXX")" && pwd -P)"
fail() { echo "FAIL: $*" >&2; exit 1; }

export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com

# The tables of a UCM codebase that the script reads. head DIR HASH: move `main`.
head() {
  sqlite3 "$1/${DB}" "INSERT INTO hash(base32) VALUES ('$2');
    INSERT INTO causal VALUES (last_insert_rowid());
    UPDATE project_branch SET causal_hash_id = last_insert_rowid();"
}
git init -q -b main "${T}/repo"
mkdir -p "${T}/repo/codebase/.unison/v2"
sqlite3 "${T}/repo/${DB}" "
  PRAGMA journal_mode = WAL;  -- as UCM's
  CREATE TABLE project(id, name);
  CREATE TABLE project_branch(project_id, name, causal_hash_id);
  CREATE TABLE hash(id INTEGER PRIMARY KEY, base32);
  CREATE TABLE causal(self_hash_id INTEGER PRIMARY KEY);
  INSERT INTO project VALUES (1, 'suswa');
  INSERT INTO project_branch VALUES (1, 'main', 0);" > /dev/null
head "${T}/repo" first
git -C "${T}/repo" add .
git -C "${T}/repo" commit -qm "Codebase"
git -C "${T}/repo" worktree add -q "${T}/tree" -b topic
main_of() {
  sqlite3 "$1/${DB}" "SELECT base32 FROM project_branch JOIN hash ON id = causal_hash_id"
}
copy() { BUILD_WORKSPACE_DIRECTORY="$1" "${RUNFILES}/codebase/copy_shared.sh" > "${T}/copy.log" 2>&1; }

# The shared codebase moves on: the worktree gets it.
head "${T}/repo" second
copy "${T}/tree" || fail "not copied: $(cat "${T}/copy.log")"
[[ "$(main_of "${T}/tree")" == second ]] || fail "the copy is not the shared codebase"
! copy "${T}/repo" || fail "the main checkout was copied over itself"

# The hook refuses the copy in the worktree, before it needs Bazel.
git -C "${T}/repo" config core.hooksPath "${RUNFILES}/tools/git/hooks"
git -C "${T}/tree" add "${DB}"
if git -C "${T}/tree" commit -qm "Copy" 2> "${T}/hook.log"; then fail "a worktree committed the codebase"; fi
grep -q 'committed from the main checkout' "${T}/hook.log" || fail "refused for another reason: $(cat "${T}/hook.log")"
git -C "${T}/tree" restore --staged "${DB}"
echo text > "${T}/tree/other"
git -C "${T}/tree" add other
git -C "${T}/tree" commit -qm "Other" 2> "${T}/hook.log" || fail "another file was refused: $(cat "${T}/hook.log")"

# Work that is only in the worktree's copy is not overwritten.
head "${T}/tree" own
if copy "${T}/tree"; then fail "work in the worktree was overwritten"; fi
grep -q '^suswa/main$' "${T}/copy.log" || fail "not named: $(cat "${T}/copy.log")"
[[ "$(main_of "${T}/tree")" == own ]] || fail "work in the worktree is gone"

echo "shared codebase tests passed"
