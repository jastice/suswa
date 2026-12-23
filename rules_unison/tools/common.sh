# Shared helpers for rules_unison tool scripts. Source this file; do not run it.
#
# Callers set PROJECT and BRANCH before using context_commands or run_ucm.

die() {
  printf 'rules_unison: %s\n' "$*" >&2
  exit 1
}

abs_path() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$PWD" "$1" ;;
  esac
}

# Remove terminal escapes and control characters from UCM output.
strip_output() {
  if command -v perl > /dev/null 2>&1; then
    perl -pe 's/\e\[[0-9;?]*[ -\/]*[@-~]//g; s/[\x00-\x08\x0B\x0C\x0E-\x1F]//g'
  else
    sed -E 's/\x1B\[[0-9;?]*[[:alpha:]]//g'
  fi
}

# make_work NAME: create a temp dir in $WORK (removed on exit) with an isolated
# HOME and XDG config dir for UCM.
make_work() {
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/rules-unison-$1.XXXXXX")"
  trap 'rm -rf "${WORK}"' EXIT
  mkdir -p "${WORK}/home" "${WORK}/config"
}

# copy_codebase DB DEST: copy the codebase that owns DB into a writable DEST.
# DB is ROOT/.unison/v2/unison.sqlite3 or ROOT/v2/unison.sqlite3.
copy_codebase() {
  local db v2_dir container source_root
  db="$(abs_path "$1")"
  [[ -f "${db}" ]] || die "codebase DB does not exist: ${db}"
  v2_dir="$(dirname "${db}")"
  container="$(dirname "${v2_dir}")"
  [[ "$(basename "${v2_dir}")" == "v2" ]] || die "expected DB under a v2 directory, got: ${db}"
  if [[ "$(basename "${container}")" == ".unison" ]]; then
    source_root="$(dirname "${container}")"
  else
    source_root="${container}"
  fi
  rm -rf "$2"
  mkdir -p "$(dirname "$2")"
  cp -R -L "${source_root}" "$2"
  chmod -R u+w "$2"
}

# open_codebase SOURCE DEST: materialize a writable codebase at DEST and set
# CODEBASE. SOURCE is either a codebase DB (copied) or a `.usync` branch export
# (imported into scratch/main of a fresh codebase, which resets PROJECT/BRANCH).
open_codebase() {
  local source
  source="$(abs_path "$1")"
  CODEBASE="$2"
  if [[ "${source}" == *.usync ]]; then
    [[ -f "${source}" ]] || die "slice does not exist: ${source}"
    printf 'sync.from-file %s /main\nquit\n' "${source}" > "${WORK}/import.commands"
    run_ucm_create "${CODEBASE}" "${WORK}/import.commands" "${WORK}/import.output" || {
      cat "${WORK}/import.output" >&2
      die "could not import slice: ${source}"
    }
    PROJECT=""
    BRANCH="main"
  else
    copy_codebase "${source}" "${CODEBASE}"
  fi
}

# Emit the UCM command that selects the branch when no project is set.
context_commands() {
  if [[ -z "${PROJECT}" && -n "${BRANCH}" ]]; then
    printf 'switch /%s\n' "${BRANCH#/}"
  fi
}

_ucm() {
  HOME="${WORK}/home" \
  PATH="${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}" \
  XDG_CONFIG_HOME="${WORK}/config" \
  "${UCM}" "$@"
}

# run_ucm CODEBASE COMMANDS OUTPUT: run UCM against an existing codebase.
run_ucm() {
  local args=(--codebase "$1" --no-file-watch)
  if [[ -n "${PROJECT}" ]]; then
    args+=(-p "${PROJECT}/${BRANCH}")
  fi
  _ucm "${args[@]}" < "$2" > "$3" 2>&1
}

# run_ucm_create CODEBASE COMMANDS OUTPUT: run UCM, creating a fresh codebase.
run_ucm_create() {
  _ucm --codebase-create "$1" --no-file-watch < "$2" > "$3" 2>&1
}
