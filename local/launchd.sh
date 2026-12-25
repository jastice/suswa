#!/usr/bin/env bash
# Runs the local service as a launchd agent: it starts at login and again after
# a crash. `install` builds //:<target> and copies its runfiles tree out of
# Bazel's directories, so the service needs neither Bazel nor this checkout.
# `update` deploys a new build and swaps it into the running service, without a
# restart; `rollback` restarts it with the copy from before the last update.
# Usage: local/launchd.sh install [serve|serve_nano]
#        local/launchd.sh update | rollback | uninstall
# Settings belong in service.env in the state directory (CONTRACT-4L.md), since
# launchd doesn't pass on your shell's environment.
set -euo pipefail

label=local.suswa
plist="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/.local/state/suswa/service.log"
app="$HOME/.local/share/suswa/service" # the deployed runfiles tree
domain="gui/$(id -u)"
path=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

usage() {
  echo "usage: $0 install [serve|serve_nano] | update | rollback | uninstall" >&2
  exit 2
}

# Removes the agent and waits until it is gone, so that it can be loaded again.
unload() {
  launchctl bootout "$domain/$label" 2>/dev/null || return 0
  while launchctl print "$domain/$label" >/dev/null 2>&1; do sleep 1; done
}

xml() {
  local text="${1//&/&amp;}"
  text="${text//</&lt;}"
  printf '%s' "${text//>/&gt;}"
}

# Builds //:<target>, and sets `command` to how `bazel run` would start it: the
# program and its arguments are on the last line of the script that it writes.
build() {
  local repo script line
  repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  script="$(mktemp)"
  (cd "$repo" && bazel run --script_path="$script" "//:$1")
  line="$(tail -n 1 "$script")"
  rm -f "$script"
  read -r -a command <<<"${line% \"\$@\"}"
}

# stage <serve target>: puts the runfiles tree of the new build in $app.new, with
# the program that swaps it in. Sets `serve_args` and `swap_command`.
stage() {
  local serve_tree swap_tree file
  build "$1"
  serve_tree="${command[0]}.runfiles"
  serve_args=("${command[@]:1}")
  build "${1/serve/swap}"
  swap_tree="${command[0]}.runfiles"
  swap_command=("./${1/serve/swap}" "${command[@]:1}")

  # Links are followed, so that nothing points back into Bazel's directories.
  # On APFS the files are clones: the weights take no further space.
  rm -rf "$app.new"
  mkdir -p "$(dirname "$app")"
  cp -cRLp "$serve_tree" "$app.new"
  # What only the swap needs. The rest of its tree is the same as the service's.
  (cd "$swap_tree" && find -L . -type f) | while IFS= read -r file; do
    [[ -e "$app.new/$file" ]] && continue
    mkdir -p "$(dirname "$app.new/$file")"
    cp -cLp "$swap_tree/$file" "$app.new/$file"
  done
}

install() {
  local target="$1" arg args=""
  stage "$target"
  for arg in "${serve_args[@]}"; do args+="<string>$(xml "$arg")</string>"; done

  unload
  if lsof -nP -iTCP:8790 -sTCP:LISTEN >/dev/null; then
    echo "Something already listens on port 8790. Stop it first." >&2
    exit 1
  fi
  rm -rf "$app" "$app.old" "$app.started" # an older copy may not fit the new agent
  mv "$app.new" "$app"
  mkdir -p "$(dirname "$plist")" "$(dirname "$log")"
  cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$app/_main/$target")</string>
    $args
  </array>
  <key>WorkingDirectory</key><string>$(xml "$app/_main")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$path</string>
    <key>LANG</key><string>en_US.UTF-8</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <!-- The model server gets SUSWA_MODEL_STOP_SECONDS (15) to stop. -->
  <key>ExitTimeOut</key><integer>30</integer>
  <!-- Without it launchd limits CPU and disk use. -->
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$(xml "$log")</string>
  <key>StandardErrorPath</key><string>$(xml "$log")</string>
</dict>
</plist>
EOF
  plutil -lint -s "$plist"
  launchctl bootstrap "$domain" "$plist"
  echo "Loaded $label ($target). Log: $log"
}

loaded() {
  launchctl print "$domain/$label" >/dev/null 2>&1 || {
    echo "$label isn't running. Use install." >&2
    exit 1
  }
}

# Whether a process has its working directory in this copy.
in_use() {
  local dirs
  dirs="$(lsof -a -u "$(id -u)" -d cwd -Fn 2>/dev/null || true)"
  [[ $'\n'"$dirs" == *$'\n'"n$1/"* ]]
}

# Removes the copy from before the last update. A swap leaves the process in the
# directory that it started in, and it can't start git or anything else without
# one, so that copy is kept as $app.started until the process has ended.
remove_old() {
  in_use "$app.started" || rm -rf "$app.started"
  if in_use "$app.old"; then
    mv "$app.old" "$app.started"
  else
    rm -rf "$app.old"
  fi
}

update() {
  local program
  loaded
  program="$(plutil -extract ProgramArguments.0 raw -o - "$plist")"
  stage "${program##*/}"
  # The process keeps its UCM runtime, so another one needs a restart.
  if ! diff -rq "$app"/+ucm* "$app.new"/+ucm* >/dev/null; then
    rm -rf "$app.new"
    echo "This build has another UCM, which needs a restart. Use install." >&2
    exit 1
  fi
  # The new copy goes where the old one was before the swap, so that the version
  # that is swapped in names the same paths as after a restart.
  remove_old
  mv "$app" "$app.old"
  mv "$app.new" "$app"
  # With the agent's environment, not this shell's: the same settings as after a
  # restart.
  if ! (cd "$app/_main" && env -i HOME="$HOME" PATH="$path" LANG=en_US.UTF-8 "${swap_command[@]}"); then
    rm -rf "$app"
    mv "$app.old" "$app"
    echo "The service didn't take the new build, so the old one stays installed. To restart with the new one, use install." >&2
    exit 1
  fi
  echo "Updated. To go back: $0 rollback"
}

rollback() {
  loaded
  [[ -d "$app.old" ]] || { echo "There is no earlier copy." >&2; exit 1; }
  rm -rf "$app.new"
  mv "$app" "$app.new"
  mv "$app.old" "$app"
  mv "$app.new" "$app.old" # so that another rollback undoes this one
  launchctl kickstart -k "$domain/$label"
  echo "Restarted with the earlier copy"
}

case "${1:-}" in
  install)
    case "${2:-serve}" in
      serve | serve_nano) install "${2:-serve}" ;;
      *) usage ;;
    esac
    ;;
  update) update ;;
  rollback) rollback ;;
  uninstall)
    unload
    rm -rf "$plist" "$app" "$app.new" "$app.old" "$app.started"
    echo "Removed $label"
    ;;
  *) usage ;;
esac
