#!/usr/bin/env bash
# Pushes what is new in the live codebase to Unison Share, then pins it in
# codebase/share.lock and refreshes the export in src/. The pre-commit hook runs
# it, so that a commit never names code that Share doesn't have.
#
# It works on a copy, so UCM and other agents can carry on meanwhile. What they
# save after that is for the next commit.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
LIVE="codebase/live/.unison/v2/unison.sqlite3"
LOCK="codebase/share.lock"

fail() { printf 'push-codebase: %s\n' "$@" >&2; exit 1; }

command -v sqlite3 > /dev/null || fail "needs sqlite3."
work="$(mktemp -d "${TMPDIR:-/tmp}/push-codebase.XXXXXX")"
trap 'rm -rf "${work}"' EXIT
copy="${work}/codebase/.unison/v2/unison.sqlite3"
mkdir -p "$(dirname "${copy}")"
# A backup by SQLite includes what is still in the write-ahead log.
sqlite3 "${LIVE}" ".backup '${copy}'"

ucm=""
while read -r remote pinned; do
  project="${remote#@*/}"  # @user/suswa/main -> suswa/main
  head="#$(sqlite3 "${copy}" "
    SELECT base32 FROM project_branch AS branch
    JOIN project ON project.id = branch.project_id
    JOIN hash ON hash.id = branch.causal_hash_id
    WHERE project.name = '${project%/*}' AND branch.name = '${project#*/}'")"
  [[ "${head}" != "#" ]] || fail "the live codebase has no ${project}."
  if [[ "${head}" == "${pinned}" ]]; then
    echo "${remote} ${pinned}" >> "${work}/lock"
    continue
  fi

  # Pinning a state without the pinned one in its history would drop work.
  [[ -n "$(sqlite3 "${copy}" "
    WITH RECURSIVE past(id) AS (
      SELECT id FROM hash WHERE base32 = '${head#\#}'
      UNION SELECT parent_id FROM causal_parent JOIN past ON causal_id = past.id)
    SELECT 1 FROM past JOIN hash USING (id) WHERE base32 = '${pinned#\#}'")" ]] \
    || fail "${LOCK} has work in ${project} that the live codebase doesn't." \
      "Bring it in first, with bazel run //codebase:ucm -- -p ${project} and: pull ${remote}"

  if [[ -z "${ucm}" ]]; then
    bazel build --noshow_progress --ui_event_filters=-info //rules_unison:ucm >&2
    ucm="${PWD}/.bazel/bin/rules_unison/ucm"
  fi
  echo "push-codebase: pushing ${project} to Unison Share..." >&2
  printf '``` ucm\n%s> push %s\n```\n' "${project}" "${remote}" > "${work}/push.md"
  pushed=""
  for try in 1 2 3; do  # Share answers 503 at times, and keeps what it got
    rm -f "${work}/push.output.md"
    # UCM's exit code is 0 for a failed transcript too.
    "${ucm}" -C "${work}/codebase" transcript.in-place "${work}/push.md" > "${work}/push.log" 2>&1 < /dev/null || true
    if [[ -s "${work}/push.output.md" ]] && ! grep -q '🛑' "${work}/push.output.md"; then
      pushed=1
      break
    fi
    sleep "$((try * ${PUSH_RETRY_SECONDS:-5}))"
  done
  if [[ -z "${pushed}" ]]; then
    head -n 40 "${work}/push.output.md" >&2 || tail -n 40 "${work}/push.log" >&2
    fail "could not push ${project}. If Share has newer work: pull ${remote} in UCM, and commit again." \
      "To commit without the new Unison code: git commit --no-verify"
  fi
  echo "${remote} ${head}" >> "${work}/lock"
done < "${LOCK}"

if ! cmp -s "${work}/lock" "${LOCK}"; then
  cp "${LOCK}" "${work}/old"
  cp "${work}/lock" "${LOCK}"
  echo "push-codebase: updating src/ from the pinned code..." >&2
  if ! bazel run --noshow_progress --ui_event_filters=-info //:src_update >&2; then
    cp "${work}/old" "${LOCK}"
    fail "could not update src/, so the pin stays as it was."
  fi
fi
