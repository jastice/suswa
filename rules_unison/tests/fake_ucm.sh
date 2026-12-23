#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" == "run.compiled" ]]; then
  printf 'fake ucm: ran %s\n' "$2"
  exit 0
fi

CODEBASE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --codebase)
      CODEBASE="$2"
      shift 2
      ;;
    --codebase-create)
      CODEBASE="$2"
      mkdir -p "${CODEBASE}/v2"
      printf 'generated sqlite\n' > "${CODEBASE}/v2/unison.sqlite3"
      shift 2
      ;;
    --no-file-watch)
      shift
      ;;
    -p)
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

if [[ -z "${CODEBASE}" ]]; then
  printf 'fake ucm: missing codebase argument\n' >&2
  exit 90
fi

if [[ -f "${CODEBASE}/v2/unison.sqlite3" ]]; then
  :
elif [[ -f "${CODEBASE}/.unison/v2/unison.sqlite3" ]]; then
  :
else
  printf 'fake ucm: wrong codebase root: %s\n' "${CODEBASE}" >&2
  find "${CODEBASE}" -maxdepth 4 -print >&2 || true
  exit 91
fi

INPUT="$(cat)"
if [[ -n "${FAKE_UCM_LOG:-}" ]]; then
  printf '%s\n---\n' "${INPUT}" >> "${FAKE_UCM_LOG}"
fi

if grep -q '^names ' <<< "${INPUT}"; then
  printf '#abc123 Term\n'
fi

if grep -q '^find ' <<< "${INPUT}"; then
  printf '  1. lib.api.gen.Foo\n'
fi

if grep -q '^sync.to-file ' <<< "${INPUT}"; then
  if grep -q '^branch.empty ' <<< "${INPUT}" && ! grep -q '^switch /rules_unison_slice$' <<< "${INPUT}"; then
    printf 'fake ucm: slice branch was not selected before export\n' >&2
    exit 92
  fi
  OUT="$(awk '/^sync.to-file / { print $2; exit }' <<< "${INPUT}")"
  printf 'slice\n' > "${OUT}"
fi

if grep -q '^compile ' <<< "${INPUT}"; then
  if ! grep -q '^switch /rules_unison_build$' <<< "${INPUT}"; then
    printf 'fake ucm: imported build branch was not selected before compile\n' >&2
    exit 93
  fi
  OUT="$(awk '/^compile / { print $3; exit }' <<< "${INPUT}")"
  printf 'bytecode\n' > "${OUT}.uc"
fi
