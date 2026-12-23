#!/usr/bin/env bash
# Runs the local service as a launchd agent: it starts at login and again after
# a crash. `install` builds //:<target> and copies its runfiles tree out of
# Bazel's directories, so the service needs neither Bazel nor this checkout.
# Install again to deploy a new build.
# Usage: local/launchd.sh install [serve|serve_nano]
#        local/launchd.sh uninstall
# Settings belong in service.env in the state directory (CONTRACT-4L.md), since
# launchd doesn't pass on your shell's environment.
set -euo pipefail

label=local.suswa
plist="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/.local/state/suswa/service.log"
app="$HOME/.local/share/suswa/service" # the deployed runfiles tree
domain="gui/$(id -u)"

usage() {
  echo "usage: $0 install [serve|serve_nano] | uninstall" >&2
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

install() {
  local target="$1" repo script command binary arg args=""
  repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  # Builds, and writes how `bazel run` would start it: the program and its
  # arguments are on the last line.
  script="$(mktemp)"
  (cd "$repo" && bazel run --script_path="$script" "//:$target")
  command="$(tail -n 1 "$script")"
  rm -f "$script"
  read -r -a command <<<"${command% \"\$@\"}"
  binary="${command[0]}"
  for arg in "${command[@]:1}"; do args+="<string>$(xml "$arg")</string>"; done

  # Links are followed, so that nothing points back into Bazel's directories.
  # On APFS the files are clones: the weights take no further space.
  rm -rf "$app.new"
  mkdir -p "$(dirname "$app")"
  cp -cRLp "$binary.runfiles" "$app.new"

  unload
  if lsof -nP -iTCP:8790 -sTCP:LISTEN >/dev/null; then
    echo "Something already listens on port 8790. Stop it first." >&2
    exit 1
  fi
  rm -rf "$app"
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
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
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

case "${1:-}" in
  install)
    case "${2:-serve}" in
      serve | serve_nano) install "${2:-serve}" ;;
      *) usage ;;
    esac
    ;;
  uninstall)
    unload
    rm -rf "$plist" "$app" "$app.new"
    echo "Removed $label"
    ;;
  *) usage ;;
esac
