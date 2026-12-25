#!/usr/bin/env bash
# Tests that a commit in the main checkout pushes new Unison code and pins it, that
# a worktree leaves that alone, and that copy_shared.sh doesn't lose work. UCM and
# Bazel are stand-ins, and the codebase has only the tables that the scripts read.
set -euo pipefail

RUNFILES="$(cd "${RUNFILES_DIR:-$0.runfiles}" && pwd)/_main"
DB="codebase/live/.unison/v2/unison.sqlite3"
LOCK="codebase/share.lock"
T="$(cd "$(mktemp -d "${TEST_TMPDIR:-/tmp}/shared-test.XXXXXX")" && pwd -P)"
fail() { echo "FAIL: $*" >&2; exit 1; }

export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com
export PUSH_RETRY_SECONDS=0 FAKE_LOG="${T}/calls"

# head DIR HASH [new]: moves `main` to a successor of it, or to one without a past.
head() {
  local parent="INSERT INTO causal_parent SELECT max(id), (SELECT causal_hash_id FROM project_branch) FROM hash;"
  [[ -z "${3:-}" ]] || parent=""
  sqlite3 "$1/${DB}" "INSERT INTO hash(base32) VALUES ('$2'); ${parent}
    INSERT INTO causal SELECT max(id) FROM hash;
    UPDATE project_branch SET causal_hash_id = (SELECT max(id) FROM hash);"
}
main_of() {
  sqlite3 "$1/${DB}" "SELECT base32 FROM project_branch JOIN hash ON id = causal_hash_id"
}
commit() { git -C "$1" commit -qm "$2" > "${T}/hook.log" 2>&1; }
pin() { git -C "${T}/repo" show "HEAD:${LOCK}"; }
copy() { BUILD_WORKSPACE_DIRECTORY="$1" "${RUNFILES}/codebase/copy_shared.sh" > "${T}/copy.log" 2>&1; }

R="${T}/repo"
git init -q -b main "${R}"
mkdir -p "$(dirname "${R}/${DB}")" "${R}/tools/git" "${R}/src" "${R}/.bazel/bin/rules_unison" "${T}/bin"
cp -RL "${RUNFILES}/tools/git/hooks" "${RUNFILES}/tools/git/push-codebase.sh" "${R}/tools/git/"
printf '/codebase/live\n/.bazel\n' > "${R}/.gitignore"
cat > "${T}/bin/bazel" << 'EOF'
#!/usr/bin/env bash
echo "bazel $*" >> "${FAKE_LOG}"
[[ "$*" != *src_update* ]] || { [[ ! -e "${FAKE_LOG%/*}/no-export" ]] && cp codebase/share.lock src/export.u; }
EOF
# Fails as often as the file `failures` has lines, as Share does at times.
cat > "${R}/.bazel/bin/rules_unison/ucm" << 'EOF'
#!/usr/bin/env bash
in="${@: -1}"
echo "ucm $(sed -n 2p "${in}")" >> "${FAKE_LOG}"
cp "${in}" "${in%.md}.output.md"
if [[ -s "${FAKE_LOG%/*}/failures" ]]; then
  sed -i.bak 1d "${FAKE_LOG%/*}/failures"
  echo '🛑 503' >> "${in%.md}.output.md"
fi
EOF
chmod +x "${T}/bin/bazel" "${R}/.bazel/bin/rules_unison/ucm"
export PATH="${T}/bin:${PATH}"

sqlite3 "${R}/${DB}" "
  PRAGMA journal_mode = WAL;  -- as UCM's
  CREATE TABLE project(id, name);
  CREATE TABLE project_branch(project_id, name, causal_hash_id);
  CREATE TABLE hash(id INTEGER PRIMARY KEY, base32);
  CREATE TABLE causal(self_hash_id INTEGER PRIMARY KEY);
  CREATE TABLE causal_parent(causal_id, parent_id);
  INSERT INTO project VALUES (1, 'suswa');
  INSERT INTO project_branch VALUES (1, 'main', 0);" > /dev/null
head "${R}" first new
echo "@me/suswa/main #first" > "${R}/${LOCK}"
git -C "${R}" add .
git -C "${R}" commit -qm "Start"
git -C "${R}" worktree add -q "${T}/tree" -b topic
git -C "${R}" config core.hooksPath tools/git/hooks

# Nothing new in the codebase: nothing is pushed.
echo text > "${R}/other"
git -C "${R}" add other
commit "${R}" "Other" || fail "$(cat "${T}/hook.log")"
[[ ! -e "${FAKE_LOG}" ]] || fail "work for a commit without new code: $(cat "${FAKE_LOG}")"

# New code: pushed, though Share fails once, and pinned with its export.
head "${R}" second
echo 1 > "${T}/failures"
echo more >> "${R}/other"
git -C "${R}" add other
commit "${R}" "New code" || fail "$(cat "${T}/hook.log")"
[[ "$(grep -c '^ucm suswa/main> push @me/suswa/main$' "${FAKE_LOG}")" == 2 ]] || fail "pushes: $(cat "${FAKE_LOG}")"
[[ "$(pin)" == "@me/suswa/main #second" ]] || fail "pinned: $(pin)"
[[ "$(git -C "${R}" show HEAD:src/export.u)" == "$(pin)" ]] || fail "the export is not from the pinned code"
[[ -z "$(git -C "${R}" status --porcelain)" ]] || fail "left over: $(git -C "${R}" status --porcelain)"

# Share is down: no commit, and the pin stays.
head "${R}" third
printf '1\n2\n3\n' > "${T}/failures"
echo more >> "${R}/other"
git -C "${R}" add other
if commit "${R}" "Offline"; then fail "committed code that Share doesn't have"; fi
grep -q 'could not push suswa/main' "${T}/hook.log" || fail "failed for another reason: $(cat "${T}/hook.log")"
[[ "$(cat "${R}/${LOCK}")" == "@me/suswa/main #second" ]] || fail "the pin moved without a push"
touch "${T}/no-export"
if commit "${R}" "No export"; then fail "committed without the export"; fi
[[ "$(cat "${R}/${LOCK}")" == "@me/suswa/main #second" ]] || fail "the pin moved without an export"
rm "${T}/no-export"
commit "${R}" "Now it works" || fail "$(cat "${T}/hook.log")"

# The pin came from elsewhere, with work that isn't here: it is not replaced.
rm "${FAKE_LOG}"
head "${R}" unrelated new
echo more >> "${R}/other"
git -C "${R}" add other
if commit "${R}" "Behind"; then fail "replaced a pin with work that isn't in the codebase"; fi
grep -q 'pull @me/suswa/main' "${T}/hook.log" || fail "failed for another reason: $(cat "${T}/hook.log")"
! grep -q '^ucm' "${FAKE_LOG}" 2> /dev/null || fail "pushed over it"

# A worktree gets a copy of the codebase, to test there.
copy "${T}/tree" || fail "not copied: $(cat "${T}/copy.log")"
[[ "$(main_of "${T}/tree")" == unrelated ]] || fail "the copy is not the shared codebase"
! copy "${R}" || fail "the main checkout was copied over itself"

# It commits other files, without a push, but not the pin or the export.
echo text > "${T}/tree/file"
git -C "${T}/tree" add file
commit "${T}/tree" "File" || fail "another file was refused: $(cat "${T}/hook.log")"
echo "@me/suswa/main #mine" > "${T}/tree/${LOCK}"
git -C "${T}/tree" add "${LOCK}"
if commit "${T}/tree" "Pin"; then fail "a worktree committed the pin"; fi
grep -q 'committed from the main checkout' "${T}/hook.log" || fail "refused for another reason: $(cat "${T}/hook.log")"

# Work that is only in the worktree's copy is not overwritten.
head "${T}/tree" own
if copy "${T}/tree"; then fail "work in the worktree was overwritten"; fi
grep -q '^suswa/main$' "${T}/copy.log" || fail "not named: $(cat "${T}/copy.log")"
[[ "$(main_of "${T}/tree")" == own ]] || fail "work in the worktree is gone"

echo "shared codebase tests passed"
