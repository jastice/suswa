#!/usr/bin/env bash
set -euo pipefail

# Locate common.sh: next to this script (source tree), under tools/ (runfiles
# tree), or in this tool's own runfiles (Bazel action).
for _common in "$(dirname "$0")/common.sh" "$(dirname "$0")/tools/common.sh" "$0".runfiles/*/rules_unison/tools/common.sh; do
  [[ -f "${_common}" ]] && { source "${_common}"; break; }
done
declare -F die > /dev/null || { printf 'rules_unison: common.sh not found from %s\n' "$0" >&2; exit 1; }

usage() {
  cat >&2 <<'EOF'
usage: freshness_test.sh --ucm UCM --codebase DB|SLICE.usync --namespace NS --generated FILE...
                         [--project PROJECT] [--branch BRANCH]
EOF
  exit 2
}

UCM="ucm"
DB=""
NAMESPACE=""
PROJECT=""
BRANCH="main"
GENERATED=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ucm) UCM="$2"; shift 2 ;;
    --codebase) DB="$2"; shift 2 ;;
    --namespace) NAMESPACE="$2"; shift 2 ;;
    --generated) GENERATED+=("$2"); shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    *) usage ;;
  esac
done

[[ -n "${DB}" && -n "${NAMESPACE}" && "${#GENERATED[@]}" -gt 0 ]] || usage

strip_output() {
  if command -v perl > /dev/null 2>&1; then
    perl -pe 's/\e\[[0-9;?]*[ -\/]*[@-~]//g; s/[\x00-\x08\x0B\x0C\x0E-\x1F]//g'
  else
    sed -E 's/\x1B\[[0-9;?]*[[:alpha:]]//g'
  fi
}

list_namespace_names() {
  local codebase="$1"
  local output_file="$2"
  local commands="${WORK}/find.commands"
  {
    context_commands
    printf 'find %s\n' "${NAMESPACE}"
    printf 'quit\n'
  } > "${commands}"
  run_ucm "${codebase}" "${commands}" "${WORK}/find.output"
  strip_output < "${WORK}/find.output" \
    | awk -v ns="${NAMESPACE}" '
        /^[[:space:]]*[0-9]+\./ {
          name=$2
          if (name == ns || index(name, ns ".") == 1) print name
        }' \
    | sort -u > "${output_file}"
}

resolve_name() {
  local codebase="$1"
  local name="$2"
  local commands="${WORK}/names.commands"
  {
    context_commands
    printf 'names %s\n' "${name}"
    printf 'quit\n'
  } > "${commands}"
  run_ucm "${codebase}" "${commands}" "${WORK}/names.output"
  strip_output < "${WORK}/names.output" \
    | awk '($1 ~ /^#[a-z0-9]+$/) && ($2 == "Term" || $2 == "Type") { print $2 " " $1; exit }'
}

build_manifest() {
  local codebase="$1"
  local names_file="$2"
  local manifest_file="$3"
  : > "${manifest_file}"
  while IFS= read -r name || [[ -n "${name}" ]]; do
    [[ -n "${name}" ]] || continue
    resolved="$(resolve_name "${codebase}" "${name}" || true)"
    if [[ -z "${resolved}" ]]; then
      printf '%s MISSING MISSING\n' "${name}" >> "${manifest_file}"
    else
      printf '%s %s\n' "${name}" "${resolved}" >> "${manifest_file}"
    fi
  done < "${names_file}"
  sort -u "${manifest_file}" -o "${manifest_file}"
}

make_work freshness

ACTUAL_CODEBASE="${WORK}/actual-codebase"
open_codebase "${DB}" "${ACTUAL_CODEBASE}"

GEN_CODEBASE="${WORK}/generated-codebase"
COMBINED_GENERATED="${WORK}/generated.u"
{
  for file in "${GENERATED[@]}"; do
    printf '\n-- rules_unison generated source: %s\n' "${file}"
    cat "${file}"
    printf '\n'
  done
} > "${COMBINED_GENERATED}"

LOAD_COMMANDS="${WORK}/load-generated.commands"
{
  printf 'load %s\n' "${COMBINED_GENERATED}"
  printf 'update\n'
  printf 'quit\n'
} > "${LOAD_COMMANDS}"
run_ucm_create "${GEN_CODEBASE}" "${LOAD_COMMANDS}" "${WORK}/load-generated.output"

if grep -E "I don't know how to|Sorry, I wasn|I couldn't find|❌" "${WORK}/load-generated.output" > /dev/null; then
  cat "${WORK}/load-generated.output" >&2
  exit 1
fi

list_namespace_names "${GEN_CODEBASE}" "${WORK}/expected.names"
list_namespace_names "${ACTUAL_CODEBASE}" "${WORK}/actual.names"

build_manifest "${GEN_CODEBASE}" "${WORK}/expected.names" "${WORK}/expected.tsv"
build_manifest "${ACTUAL_CODEBASE}" "${WORK}/actual.names" "${WORK}/actual.tsv"

if ! diff -u "${WORK}/expected.tsv" "${WORK}/actual.tsv"; then
  printf '\nrules_unison: generated Unison namespace is stale: %s\n' "${NAMESPACE}" >&2
  printf 'Expected manifest:\n' >&2
  cat "${WORK}/expected.tsv" >&2
  printf '\nActual manifest:\n' >&2
  cat "${WORK}/actual.tsv" >&2
  exit 1
fi

printf 'rules_unison: generated namespace is fresh: %s\n' "${NAMESPACE}"
