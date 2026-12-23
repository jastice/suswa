#!/usr/bin/env bash
# Git merge driver for UCM SQLite codebases.
#
#   merge-codebase.sh OURS THEIRS
#
# Git calls it as `merge-codebase.sh %A %B` (see install.sh). OURS is
# overwritten with the merged codebase on success. The common ancestor is not
# needed: UCM finds it from the causal history stored in both codebases.
#
# For every UCM project in THEIRS, the driver exports THEIRS's `main` branch and
# runs UCM's `merge` into OURS's `main`. Projects only in THEIRS are added.
# Projects only in OURS are kept. Other branches are not merged.
#
# On a name conflict OURS is left untouched, the driver exits 1 (git reports a
# conflict), and it prints the UCM commands to finish the merge by hand.
#
# Set UCM to a ucm binary; otherwise the repo's pinned UCM is used via Bazel.
set -euo pipefail

OURS="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
THEIRS="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"

if [[ -z "${UCM:-}" ]]; then
  root="$(git rev-parse --show-toplevel)"
  UCM="$(git rev-parse --absolute-git-dir)/unison-ucm"
  (cd "${root}" && bazel run --noshow_progress --ui_event_filters=-info \
    --script_path="${UCM}" //rules_unison:ucm >&2)
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/unison-merge.XXXXXX")"
trap 'rm -rf "${WORK}"' EXIT
mkdir -p "${WORK}/home" "${WORK}/ours/.unison/v2" "${WORK}/theirs/.unison/v2"
cp "${OURS}" "${WORK}/ours/.unison/v2/unison.sqlite3"
cp "${THEIRS}" "${WORK}/theirs/.unison/v2/unison.sqlite3"

# ucm CODEBASE [ARGS...] < commands: run UCM, print output without ANSI codes.
ucm() {
  local codebase="$1"
  shift
  (cd "${WORK}" && HOME="${WORK}/home" "${UCM}" --codebase "${codebase}" --no-file-watch "$@" 2>&1) \
    | sed $'s/\x1b\\[[0-9;]*m//g'
}

projects() {
  printf 'projects\nquit\n' | ucm "$1" | sed -nE 's/^[[:space:]]+[0-9]+\. ([A-Za-z0-9_-]+)$/\1/p'
}

ours_projects="$(projects "${WORK}/ours")"
conflicts=()

for project in $(projects "${WORK}/theirs"); do
  export_file="${WORK}/${project}.usync"
  printf 'sync.to-file %s\nquit\n' "${export_file}" \
    | ucm "${WORK}/theirs" -p "${project}/main" > "${WORK}/${project}.export.log"
  [[ -s "${export_file}" ]] || { cat "${WORK}/${project}.export.log" >&2; exit 2; }

  if ! grep -qx "${project}" <<< "${ours_projects}"; then
    printf 'project.create-empty %s\nswitch %s/main\nsync.from-file %s /main\nquit\n' \
      "${project}" "${project}" "${export_file}" | ucm "${WORK}/ours" > "${WORK}/${project}.merge.log"
    printf 'unison merge: added project %s\n' "${project}" >&2
    continue
  fi

  printf 'sync.from-file %s /incoming\nswitch /main\nmerge /incoming\nbranches\nquit\n' "${export_file}" \
    | ucm "${WORK}/ours" -p "${project}/main" > "${WORK}/${project}.merge.log"
  if grep -q 'merge-incoming-into-main' "${WORK}/${project}.merge.log"; then
    conflicts+=("${project}")
  else
    printf 'switch /main\nbranch.delete /incoming\nquit\n' \
      | ucm "${WORK}/ours" -p "${project}/main" > /dev/null
    printf 'unison merge: merged project %s\n' "${project}" >&2
  fi
done

if [[ "${#conflicts[@]}" -gt 0 ]]; then
  keep="$(git rev-parse --absolute-git-dir 2>/dev/null || echo "${TMPDIR:-/tmp}")/unison-merge"
  mkdir -p "${keep}"
  {
    printf '\nunison merge: name conflicts in: %s\n' "${conflicts[*]}"
    printf 'The codebase was left as "ours". To finish, for each project run:\n\n'
    for project in "${conflicts[@]}"; do
      cp "${WORK}/${project}.usync" "${keep}/${project}.usync"
      printf '  bazel run //codebase:ucm -- -p %s/main\n' "${project}"
      printf '    sync.from-file %s/%s.usync /incoming\n' "${keep}" "${project}"
      printf '    merge /incoming      # conflicts are written to scratch.u\n'
      printf '    (edit scratch.u)  then: load scratch.u, update\n\n'
    done
    printf 'Then: git add codebase/.unison/v2/unison.sqlite3\n'
  } >&2
  exit 1
fi

cp "${WORK}/ours/.unison/v2/unison.sqlite3" "${OURS}"
