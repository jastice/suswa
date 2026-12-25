#!/usr/bin/env bash
# Copies the live codebase, the main checkout's, over the copy in this git
# worktree, so that Bazel can build and test a branch of it here (--//codebase:live).
set -euo pipefail

cd "${BUILD_WORKSPACE_DIRECTORY:?run this with bazel run}"
DB="codebase/live/.unison/v2/unison.sqlite3"
common="$(git rev-parse --path-format=absolute --git-common-dir)"
if [[ "${common}" == "$(git rev-parse --absolute-git-dir)" ]]; then
  echo "This is the main checkout: its codebase is the shared one." >&2
  exit 1
fi
shared="${common%/.git}/${DB}"

# Not opened read-only: SQLite can't do that in WAL mode while nobody else has it open.
# Worktrees from before the codebase was shared can have work in their own copy.
missing=""
if [[ -f "${DB}" ]] && ! missing="$(sqlite3 "${DB}" "
  ATTACH '${shared}' AS shared;
  SELECT project.name || '/' || branch.name FROM main.project_branch AS branch
  JOIN main.project ON project.id = branch.project_id
  JOIN main.hash ON hash.id = branch.causal_hash_id
  WHERE hash.base32 NOT IN (
    SELECT base32 FROM shared.hash JOIN shared.causal ON self_hash_id = hash.id)")"; then
  echo "Could not compare this worktree's codebase with the shared one." >&2
  exit 1
fi
if [[ -n "${missing}" ]]; then
  {
    echo "This worktree's codebase has work that the shared one doesn't:"
    echo "${missing}"
    echo "Bring each into a branch there first (bazel run //codebase:ucm), e.g.:"
    echo "  sync.from-codebase ${PWD}/codebase/live suswa/main suswa/my-topic"
  } >&2
  exit 1
fi

# A backup by SQLite includes what is still in the write-ahead log.
mkdir -p "$(dirname "${DB}")"
rm -f "${DB}.new"
sqlite3 "${shared}" ".backup '${DB}.new'"
rm -f "${DB}-wal" "${DB}-shm"
mv "${DB}.new" "${DB}"
echo "Copied. Test a branch with: bazel test //... --//codebase:live=<branch>"
