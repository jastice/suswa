#!/usr/bin/env bash
set -euo pipefail

find_repo_root() {
  local candidates=()
  if [[ -n "${TEST_SRCDIR:-}" ]]; then
    if [[ -n "${TEST_WORKSPACE:-}" ]]; then
      candidates+=("${TEST_SRCDIR}/${TEST_WORKSPACE}")
    fi
    candidates+=("${TEST_SRCDIR}/_main")
  fi
  candidates+=("$(cd "$(dirname "$0")/../.." && pwd)")

  local candidate
  for candidate in "${candidates[@]}"; do
    if [[ -f "${candidate}/rules_unison/tools/slice_usync.sh" ]]; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done

  printf 'could not find repo root from %s\n' "$0" >&2
  return 1
}

make_codebase() {
  local root="$1"
  mkdir -p "${root}/.unison/v2"
  printf 'fake sqlite\n' > "${root}/.unison/v2/unison.sqlite3"
  printf 'sidecar\n' > "${root}/.unison/sidecar"
}

assert_log_contains() {
  local needle="$1"
  if ! grep -Fq "${needle}" "${FAKE_UCM_LOG}"; then
    printf 'expected fake UCM log to contain: %s\n' "${needle}" >&2
    printf 'actual log:\n' >&2
    cat "${FAKE_UCM_LOG}" >&2
    exit 1
  fi
}

REPO_ROOT="$(find_repo_root)"
WORK="$(mktemp -d "${TEST_TMPDIR:-/tmp}/rules-unison-helper-test.XXXXXX")"
trap 'rm -rf "${WORK}"' EXIT

FAKE_UCM_LOG="${WORK}/ucm.log"
export FAKE_UCM_LOG
FAKE_UCM="${REPO_ROOT}/rules_unison/tests/fake_ucm.sh"

make_codebase "${WORK}/source"
DB="${WORK}/source/.unison/v2/unison.sqlite3"

TERMS="${WORK}/terms.txt"
printf 'Server.**\n' > "${TERMS}"
"${REPO_ROOT}/rules_unison/tools/run_tests.sh" \
  --ucm "${FAKE_UCM}" \
  --codebase "${DB}" \
  --terms-file "${TERMS}"
assert_log_contains 'test Server'

ROOTS="${WORK}/roots.txt"
SLICE="${WORK}/server.usync"
printf 'Server.main\n' > "${ROOTS}"
"${REPO_ROOT}/rules_unison/tools/slice_usync.sh" \
  --ucm "${FAKE_UCM}" \
  --codebase "${DB}" \
  --roots-file "${ROOTS}" \
  --out "${SLICE}"
[[ -s "${SLICE}" ]]
assert_log_contains 'switch /rules_unison_slice'
assert_log_contains 'alias.term #abc123 Server.main'

BINARY="${WORK}/server.uc"
"${REPO_ROOT}/rules_unison/tools/compile_usync.sh" \
  --ucm "${FAKE_UCM}" \
  --slice "${SLICE}" \
  --main Server.main \
  --out "${BINARY}"
[[ -s "${BINARY}" ]]
assert_log_contains 'switch /rules_unison_build'
assert_log_contains "compile Server.main ${WORK}/server"

DATABASE="${WORK}/server.sqlite3"
"${REPO_ROOT}/rules_unison/tools/import_usync.sh" \
  --ucm "${FAKE_UCM}" \
  --slice "${SLICE}" \
  --out "${DATABASE}"
[[ -s "${DATABASE}" ]]
assert_log_contains "sync.from-file ${SLICE} /main"

GENERATED="${WORK}/generated.u"
printf 'lib.api.gen.Foo = 1\n' > "${GENERATED}"
"${REPO_ROOT}/rules_unison/tools/freshness_test.sh" \
  --ucm "${FAKE_UCM}" \
  --codebase "${DB}" \
  --namespace lib.api.gen \
  --generated "${GENERATED}"
assert_log_contains 'find lib.api.gen'

printf 'helper script tests passed\n'
