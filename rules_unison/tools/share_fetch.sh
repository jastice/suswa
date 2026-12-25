#!/usr/bin/env bash
# Writes one state of a Unison Share project, named by its hash, to a `.usync` file.
#
# What was cloned stays in a cache, so that the next state only downloads what is
# new. Only clones go into it, no local codebase: the hash of a definition leaves
# out the names of its variables, Share keeps the first version anyone uploaded,
# and the text export should be the same for everyone.
set -euo pipefail

source "$(dirname "$0")/common.sh"

UCM="" REMOTE="" HASH="" OUT=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --ucm) UCM="$2" ;;
    --remote) REMOTE="$2" ;;  # @user/project/branch
    --hash) HASH="$2" ;;      # the full causal hash, #...
    --out) OUT="$(abs_path "$2")" ;;
    *) die "share_fetch.sh: unknown option $1" ;;
  esac
  shift 2
done
[[ "${HASH}" =~ ^#[a-v0-9]{50,}$ ]] || die "not a full hash: ${HASH}"

make_work share
PROJECT="" BRANCH=""
CODEBASE="${WORK}/codebase"
CACHE="${UNISON_SHARE_CACHE:-${XDG_CACHE_HOME:-${HOME}/.cache}/rules_unison/share}/${REMOTE//\//_}.sqlite3"

# The cache is only copied and replaced as a whole, so fetches can run at once.
from_cache() {
  [[ -f "${CACHE}" ]] || return 1
  rm -rf "${CODEBASE}"
  mkdir -p "${CODEBASE}/.unison/v2"
  cp "${CACHE}" "${CODEBASE}/.unison/v2/unison.sqlite3"
}

# With the user's own HOME, for the login that a private project needs.
clone() {
  local try open
  for try in 1 2 3; do
    open=(--codebase "${CODEBASE}")
    if ! from_cache; then
      rm -rf "${CODEBASE}"
      open=(--codebase-create "${CODEBASE}")
    fi
    printf 'clone %s fetched-%s/main\nquit\n' "${REMOTE}" "$$-${RANDOM}" > "${WORK}/clone.commands"
    "${UCM}" "${open[@]}" --no-file-watch < "${WORK}/clone.commands" > "${WORK}/clone.output" 2>&1 || true
    if grep "Cloned " "${WORK}/clone.output" > /dev/null; then
      mkdir -p "$(dirname "${CACHE}")"
      cp "${CODEBASE}/.unison/v2/unison.sqlite3" "${CACHE}.$$"
      mv "${CACHE}.$$" "${CACHE}"
      return
    fi
    printf 'rules_unison: cloning %s failed (try %s of 3)\n' "${REMOTE}" "${try}" >&2
    sleep "$((try * 5))"
  done
  strip_output < "${WORK}/clone.output" > "${WORK}/clone.text"
  tail -n 30 "${WORK}/clone.text" >&2
  die "could not clone ${REMOTE}. A private project needs a login: run auth.login in UCM."
}

# Without its history the export is a third smaller, and it only changes with the code.
export_pin() {
  rm -f "${OUT}"
  cat > "${WORK}/pin.commands" << EOF
project.create-empty rules-unison-pin
reset ${HASH}
history
branch.squash /main /pinned
switch /pinned
sync.to-file ${OUT}
quit
EOF
  run_ucm "${CODEBASE}" "${WORK}/pin.commands" "${WORK}/pin.output" || true
  strip_output < "${WORK}/pin.output" > "${WORK}/pin.text"
  grep -qE "^[^[:alnum:]]+1\. ${HASH:0:11}" "${WORK}/pin.text" && [[ -s "${OUT}" ]]
}

mkdir -p "$(dirname "${OUT}")"
if ! from_cache || ! export_pin; then
  clone
  if ! export_pin; then
    tail -n 40 "${WORK}/pin.text" >&2
    die "${REMOTE} doesn't have ${HASH}. Was its history rewritten, or never pushed?"
  fi
fi
