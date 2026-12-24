#!/usr/bin/env bash
# Git merge driver for UCM SQLite codebases.
#
#   merge-codebase.sh OURS THEIRS
#
# Git calls it as `merge-codebase.sh %A %B` (see install.sh). OURS is
# overwritten with the merged codebase on success. The common ancestor is not
# needed: UCM finds it from the causal history stored in both codebases.
#
# For every UCM project in THEIRS, the driver copies THEIRS's `main` branch into
# OURS and runs UCM's `merge` into OURS's `main`. Projects only in THEIRS are
# added. Projects only in OURS are kept. Other branches are not merged.
#
# UCM's sync reads a branch's whole history and libraries, also when there is
# nothing to copy. So a project is skipped if OURS's `main` already contains
# THEIRS's. That is read with sqlite3; without it, every project is synced.
#
# On a conflict OURS is left untouched and the driver exits 1 (git reports a
# conflict). The codebase as far as it was merged, and UCM's files with the
# definitions to fix, are kept in `unison-merge` in the git directory, and the
# driver prints the commands to finish the merge there.
#
# If one side replaced a library under the same name, UCM keeps both versions, as
# NAME__0 and NAME__1. That can be wanted while code moves from one to the other,
# so the merge succeeds, and the driver says that it happened.
#
# Set UCM to a ucm binary; otherwise the repo's pinned UCM is used via Bazel.
set -euo pipefail

OURS="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
THEIRS="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
DB=".unison/v2/unison.sqlite3"

if [[ -z "${UCM:-}" ]]; then
  root="$(git rev-parse --show-toplevel)"
  (cd "${root}" && bazel build --noshow_progress --ui_event_filters=-info //rules_unison:ucm >&2)
  # Not a `bazel run` script: that changes the directory, and UCM writes the
  # definitions to fix to the current one.
  UCM="$(cd -P "${root}/.bazel/bin/rules_unison" && pwd)/ucm"
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/unison-merge.XXXXXX")"
trap 'rm -rf "${WORK}"' EXIT
mkdir -p "${WORK}/home"

# codebase NAME DATABASE: a codebase in WORK with a copy of DATABASE.
codebase() {
  mkdir -p "${WORK}/$1/.unison/v2"
  cp "$2" "${WORK}/$1/${DB}"
  chmod u+w "${WORK}/$1/${DB}"
}
codebase ours "${OURS}"
codebase theirs "${THEIRS}"

# ucm CODEBASE [ARGS...] < commands: run UCM, print output without ANSI codes.
ucm() {
  local codebase="$1"
  shift
  (cd "${WORK}" && HOME="${WORK}/home" "${UCM}" --codebase "${WORK}/${codebase}" --no-file-watch "$@" 2>&1) \
    | sed $'s/\x1b\\[[0-9;]*m//g'
}

projects() {
  printf 'projects\nquit\n' | ucm "$1" | sed -nE 's/^[[:space:]]+[0-9]+\. ([A-Za-z0-9_-]+)$/\1/p'
}

# head_of CODEBASE PROJECT: the hash of PROJECT's `main`.
head_of() {
  sqlite3 "${WORK}/$1/${DB}" "
    SELECT hash.base32 FROM project_branch AS branch
    JOIN project ON project.id = branch.project_id
    JOIN hash ON hash.id = branch.causal_hash_id
    WHERE project.name = '$2' AND branch.name = 'main'"
}

# contains PROJECT HASH: whether `main` of PROJECT in ours is HASH or a successor.
contains() {
  [[ "$(sqlite3 "${WORK}/ours/${DB}" "
    WITH RECURSIVE history(id) AS (
      SELECT branch.causal_hash_id FROM project_branch AS branch
      JOIN project ON project.id = branch.project_id
      WHERE project.name = '$1' AND branch.name = 'main'
      UNION
      SELECT parent_id FROM history JOIN causal_parent ON causal_id = history.id
    )
    SELECT count(*) FROM history JOIN hash ON hash.id = history.id
    WHERE hash.base32 = '$2'")" == 1 ]]
}

# duplicates < output of `ls lib`: the libraries that it has as NAME__0 and NAME__1.
duplicates() {
  local libs
  libs="$(sed -nE 's/^[[:space:]]+[0-9]+\. +([^ ]+)\. +\(.*/\1/p')"
  for lib in ${libs}; do
    if [[ "${lib}" == *__0 ]] && grep -qxF "${lib%__0}__1" <<< "${libs}"; then
      printf '%s\n' "${lib%__0}"
    fi
  done
}

# report_duplicate PROJECT LIB: say which side each version is from. PROJECT must
# still have the branch `incoming`.
report_duplicate() {
  local first="ours" second="theirs"
  if printf 'diff.namespace /incoming:lib.%s /main:lib.%s__0\nquit\n' "$2" "$2" \
    | ucm ours -p "$1/main" | grep -c 'namespaces are identical' > /dev/null; then
    first="theirs" second="ours"
  fi
  {
    printf '\nunison merge: %s now has two versions of the library %s:\n' "$1" "$2"
    printf '  %s__0 is from "%s", %s__1 from "%s".\n' "$2" "${first}" "$2" "${second}"
    printf 'To move everything to the second, or the other way round to the first:\n'
    printf '  bazel run //codebase:ucm -- -p %s/main\n' "$1"
    printf '    upgrade %s__0 %s__1\n\n' "$2" "$2"
  } >&2
}

# failed PROJECT: stop because UCM did not do what it was asked to.
failed() {
  printf 'unison merge: UCM could not merge %s:\n' "$1" >&2
  cat "${WORK}/$1.log" >&2
  exit 2
}

ours_projects="$(projects ours)"
conflicts=()

for project in $(projects theirs); do
  log="${WORK}/${project}.log"
  head=""
  if command -v sqlite3 > /dev/null; then
    head="$(head_of theirs "${project}")"
  fi

  if ! grep -qx "${project}" <<< "${ours_projects}"; then
    printf 'project.create-empty %s\nsync.from-codebase %s %s/main %s/main\nquit\n' \
      "${project}" "${WORK}/theirs" "${project}" "${project}" | ucm ours > "${log}"
    if [[ -n "${head}" ]] && ! contains "${project}" "${head}"; then failed "${project}"; fi
    printf 'unison merge: added project %s\n' "${project}" >&2
    continue
  fi

  if [[ -n "${head}" ]] && contains "${project}" "${head}"; then
    printf 'unison merge: nothing new in project %s\n' "${project}" >&2
    continue
  fi

  # One session, so that UCM loads the project once. The sync switches to its target.
  printf 'sync.from-codebase %s %s/main %s/incoming\nswitch /main\nmerge /incoming\nbranches\nls lib\nquit\n' \
    "${WORK}/theirs" "${project}" "${project}" | ucm ours -p "${project}/main" > "${log}"
  grep -qE '^ +[0-9]+\. +incoming( |$)' "${log}" || failed "${project}"
  if grep -q 'merge-incoming-into-main' "${log}"; then
    conflicts+=("${project}")
    continue
  fi
  if [[ -n "${head}" ]] && ! contains "${project}" "${head}"; then failed "${project}"; fi

  after="$(duplicates < "${log}")"
  if [[ -n "${after}" ]]; then
    # Report only the ones that this merge made.
    [[ -d "${WORK}/before" ]] || codebase before "${OURS}"
    before="$(printf 'ls lib\nquit\n' | ucm before -p "${project}/main" | duplicates)"
    for lib in ${after}; do
      grep -qxF "${lib}" <<< "${before}" || report_duplicate "${project}" "${lib}"
    done
  fi
  printf 'switch /main\nbranch.delete /incoming\nquit\n' | ucm ours -p "${project}/main" > /dev/null
  printf 'unison merge: merged project %s\n' "${project}" >&2
done

if [[ "${#conflicts[@]}" -gt 0 ]]; then
  keep="$(git rev-parse --absolute-git-dir 2> /dev/null || printf '%s' "${TMPDIR:-/tmp}")/unison-merge"
  rm -rf "${keep}"
  mkdir -p "${keep}"
  mv "${WORK}/ours" "${keep}/codebase"
  {
    printf '\nunison merge: conflicts in: %s\n' "${conflicts[*]}"
    printf 'The codebase was left as "ours". The merge so far is in %s.\n' "${keep}"
    printf 'To finish, for each project fix the definitions in its file, then run:\n\n'
    for project in "${conflicts[@]}"; do
      file="$(grep -oE 'merge-incoming-into-main-[0-9a-z]+\.u' "${WORK}/${project}.log" | head -n 1)"
      [[ -n "${file}" && -f "${WORK}/${file}" ]] || failed "${project}"
      mv "${WORK}/${file}" "${keep}/${project}.u"
      printf '  %q --codebase %q -p %s/merge-incoming-into-main\n' "${UCM}" "${keep}/codebase" "${project}"
      printf '    load %s\n' "${keep}/${project}.u"
      printf '    update\n'
      printf '    branch.delete /incoming\n\n'
    done
    printf 'Then close every UCM and MCP server on the codebase in the repository, and run:\n'
    printf '  mv %q codebase/%s\n' "${keep}/codebase/${DB}" "${DB}"
    printf '  git add codebase/%s\n' "${DB}"
  } >&2
  exit 1
fi

cp "${WORK}/ours/${DB}" "${OURS}"
