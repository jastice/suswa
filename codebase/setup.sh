#!/usr/bin/env bash
# Creates the live codebase, codebase/live, from Unison Share: `bazel run //codebase:setup`.
set -euo pipefail

ucm="${PWD}/$1"
export RUNFILES_DIR="${PWD%/*}"  # for that launcher
cd "${BUILD_WORKSPACE_DIRECTORY:?run this with bazel run}"
if [[ "$(git rev-parse --absolute-git-dir)" != "$(git rev-parse --path-format=absolute --git-common-dir)" ]]; then
  echo "Run this in the main checkout: worktrees use its codebase." >&2
  exit 1
fi
if [[ -e codebase/live/.unison ]]; then
  echo "codebase/live exists already. To bring in what is new on Share, pull each project in UCM." >&2
  exit 1
fi

rm -rf codebase/live.new
trap 'rm -rf codebase/live.new' EXIT
while read -r remote hash; do
  project="${remote#@*/}"
  echo "Cloning ${remote}..."
  open=(--codebase codebase/live.new)
  [[ -e codebase/live.new ]] || open=(--codebase-create codebase/live.new)
  output="$(printf 'clone %s %s\nquit\n' "${remote}" "${project}" | "${ucm}" "${open[@]}" --no-file-watch 2>&1)" || true
  if [[ "${output}" != *"Cloned "* ]]; then
    printf '%s\n' "${output}" | tail -n 30 >&2
    echo "Failed. A private project needs a login: run auth.login in UCM." >&2
    exit 1
  fi
done < codebase/share.lock
mkdir -p codebase/live
mv codebase/live.new/.unison codebase/live/
echo "Created codebase/live. Open it with: bazel run //codebase:ucm -- -p suswa/main"
