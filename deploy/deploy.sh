#!/usr/bin/env bash
# Deploy a Unison program to the host by syncing its hashes into the live
# codebase there.
#
#   deploy.sh <target> <name>       ship //:<target> as deploy/<name>
#   deploy.sh --log <name>          the reflog of deploy/<name>: what was live when
#   deploy.sh --rollback <name>     reset deploy/<name> to its previous state
#   deploy.sh --reset <name> <#ns>  reset deploy/<name> to a namespace hash from --log
#   deploy.sh --status              the deployed programs (branches of `deploy`)
#
# The host codebase (~agentmem/codebase) holds one UCM project, `deploy`, with
# a branch per program. A deploy sends the target's slice: the `.usync` file
# rules_unison builds with just the main term's closure (tens of KB, not the
# repo codebase). `sync.from-file` imports the hashes the host lacks and makes
# the slice the branch's new state in one step, so the flip is atomic. Earlier
# states stay in the database, and the branch reflog is the deploy log.
# Programs run from the codebase: `ucm -c ~/codebase run deploy/<name>:.<main>`.
# A running process keeps its code; the flip takes effect on the next start,
# and for <name> = agentmem the script restarts agentmem.service if enabled.
#
# Environment: SUSWA_HOST (required, user@host), a user with sudo.
set -euo pipefail
host=${SUSWA_HOST:-}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/.." && pwd)

die() { echo "deploy: $*" >&2; exit 1; }
[ -n "$host" ] || die "set SUSWA_HOST to user@host"
valid_name() { [[ $1 =~ ^[a-z][a-z0-9-]*$ ]] || die "bad name '$1' (lowercase, digits, -)"; }

# Run UCM commands (one per line on stdin) on the host's live codebase as
# agentmem, under a lock so deploys don't interleave. Prints UCM's output.
host_ucm() {
  local cmds; cmds=$(cat)
  ssh -o BatchMode=yes "$host" "sudo -iu agentmem bash -s" <<EOF
set -euo pipefail
t=\$(mktemp -d)
{ echo '\`\`\`ucm'; cat <<'CMDS'
$cmds
CMDS
echo '\`\`\`'; } > \$t/run.md
rc=0
flock ~/state/deploy.lock ucm transcript.in-place -c ~/codebase \$t/run.md > \$t/log 2>&1 || rc=\$?
cat \$t/run.output.md 2>/dev/null || cat \$t/log
rm -rf \$t
exit \$rc
EOF
}

restart_if_service() {
  [ "$1" = agentmem ] || return 0
  if ssh -o BatchMode=yes "$host" 'systemctl is-enabled --quiet agentmem'; then
    ssh -o BatchMode=yes "$host" 'sudo systemctl restart agentmem && systemctl is-active agentmem'
  else
    echo "agentmem.service is not enabled; not restarting"
  fi
}

# Namespace hash of entry <n> in deploy/<name>'s reflog.
reflog_hash() {
  printf '%s\n' "> switch deploy/$1" "> reflog" | host_ucm \
    | awk -v n="$2." '$1==n {for (i=1;i<=NF;i++) if ($i ~ /^#/) {print $i; exit}}'
}

reset_to() {
  [[ $2 =~ ^#[a-z0-9]+$ ]] || die "bad namespace hash '$2'"
  printf '%s\n' "> switch deploy/$1" "> reset $2" "> ls" | host_ucm | sed -n '/> reset/,$p'
  restart_if_service "$1"
}

case "${1:-}" in
  --status)
    printf '%s\n' '> switch deploy/main' '> branches' | host_ucm | sed -n '/> branches/,$p'
    ;;
  --log)
    valid_name "${2:-}"
    printf '%s\n' "> switch deploy/$2" "> reflog" | host_ucm | sed -n '/> reflog/,$p'
    ;;
  --rollback)
    valid_name "${2:-}"
    prev=$(reflog_hash "$2" 2)
    [ -n "$prev" ] || die "deploy/$2 has no earlier state"
    echo "deploy/$2 -> $prev"
    reset_to "$2" "$prev"
    ;;
  --reset)
    valid_name "${2:-}"; reset_to "$2" "${3:-}"
    ;;
  ""|-*) sed -n 4,10p "$0"; exit 2 ;;

  *)
    target=$1; name=${2:-}; valid_name "$name"
    label=//:$target
    cd "$root"
    main=$(bazel query --output=build "$label" 2>/dev/null \
      | sed -n 's/^ *main = "\(.*\)",$/\1/p')
    [ -n "$main" ] || die "$label is not a unison_binary"
    bazel build "$label" 2>&1 | tail -1
    slice=$(bazel info bazel-bin 2>/dev/null)/$target.slice.usync
    [ -s "$slice" ] || die "no slice at $slice"
    echo "$target: $main, slice $(wc -c < "$slice" | tr -d ' ') bytes"

    tmp=/tmp/agentmem-$name-$$.usync
    scp -q -o BatchMode=yes "$slice" "$host:$tmp"
    ssh -o BatchMode=yes "$host" "chmod 644 $tmp"
    printf '%s\n' '> switch deploy/main' "> sync.from-file $tmp /$name" \
      "> switch deploy/$name" "> names .$main" | host_ucm | grep -E "^\s+#" || true
    ssh -o BatchMode=yes "$host" "rm -f $tmp"
    echo "live: deploy/$name"
    echo "run:  ucm -c ~/codebase run deploy/$name:.$main"
    restart_if_service "$name"
    ;;
esac
