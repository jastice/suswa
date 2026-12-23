#!/usr/bin/env bash
# Set up an Ubuntu host for the agentmem harness (option A). Idempotent: rerun
# it after changing anything here. Run as a user with sudo, on the host:
#   ssh <host> 'bash -s' < setup-host.sh
# It never overwrites /etc/agentmem/agentmem.env once that exists.
set -euo pipefail

UCM_VERSION=2.0.2
# Same pin as rules_unison/extensions.bzl.
UCM_SHA256_LINUX_X64=fbac62b4ef3938a35f18e75d6af2548836e8967ec5c91cddf0502f95816823fe
UCM_SHA256_LINUX_ARM64=1ee5883fd5234d6e752c805f4355d6779c259dd0df0c33a1087ee41459512ad4

SVC=agentmem          # runs the harness, owns the codebase and state
TOOLS=agentmem-tools  # runs the agent's shell tool; can't read $SVC's home

# --- packages ---------------------------------------------------------------
export DEBIAN_FRONTEND=noninteractive
# libsodium-dev for the unversioned libsodium.so, which is all that unisodium's
# loadSystem looks for (libsodium23 alone has only libsodium.so.23).
sudo -E apt-get install -y -qq curl git sqlite3 libsodium23 libsodium-dev >/dev/null

# cloudflared, from Cloudflare's apt repository. The tunnel itself is created
# in the Cloudflare dashboard and installed with its token (see README).
if ! command -v cloudflared >/dev/null; then
  sudo mkdir -p --mode=0755 /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
    | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
  echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared $(. /etc/os-release && echo "$VERSION_CODENAME") main" \
    | sudo tee /etc/apt/sources.list.d/cloudflared.list >/dev/null
  sudo apt-get update -qq
  sudo -E apt-get install -y -qq cloudflared >/dev/null
fi

# --- users ------------------------------------------------------------------
id "$SVC" >/dev/null 2>&1 \
  || sudo useradd --create-home --shell /bin/bash --comment "agentmem harness" "$SVC"
id "$TOOLS" >/dev/null 2>&1 \
  || sudo useradd --create-home --shell /usr/sbin/nologin --comment "agentmem tool shell" "$TOOLS"
sudo passwd -l "$SVC" >/dev/null
sudo passwd -l "$TOOLS" >/dev/null
sudo chmod 750 "/home/$SVC"
sudo chmod 750 "/home/$TOOLS"
sudo -u "$SVC" mkdir -p "/home/$SVC/state"

# The harness may run commands as $TOOLS (Phase 4: the shell tool goes through
# `sudo -u`), and nothing else. $TOOLS has no sudo at all.
rule="$SVC ALL=($TOOLS) NOPASSWD: ALL"
tmp=$(mktemp)
printf '# Managed by deploy/setup-host.sh\n%s\n' "$rule" > "$tmp"
sudo visudo -cqf "$tmp"
sudo install -o root -g root -m 440 "$tmp" /etc/sudoers.d/agentmem
rm -f "$tmp"

# --- UCM --------------------------------------------------------------------
case "$(uname -m)" in
  x86_64)  plat=linux-x64;   sha=$UCM_SHA256_LINUX_X64 ;;
  aarch64) plat=linux-arm64; sha=$UCM_SHA256_LINUX_ARM64 ;;
  *) echo "unsupported arch $(uname -m)" >&2; exit 1 ;;
esac
dest=/opt/ucm/$UCM_VERSION
if [ ! -x "$dest/ucm" ]; then
  tmp=$(mktemp -d)
  curl -fsSL -o "$tmp/ucm.tar.gz" \
    "https://github.com/unisonweb/unison/releases/download/release/$UCM_VERSION/ucm-$plat.tar.gz"
  echo "$sha  $tmp/ucm.tar.gz" | sha256sum -c -
  sudo mkdir -p "$dest"
  sudo tar -xzf "$tmp/ucm.tar.gz" -C "$dest"
  rm -rf "$tmp"
fi
sudo ln -sfn "$dest/ucm" /usr/local/bin/ucm

# --- live codebase ----------------------------------------------------------
# Holds only what deploy.sh syncs in: project `deploy`, a branch per program.
if ! sudo test -e "/home/$SVC/codebase/.unison"; then
  sudo -u "$SVC" -H bash -s <<'AS_SVC'
set -euo pipefail
cd ~; t=$(mktemp -d)
printf '%s\n' '```ucm' '> project.create-empty deploy' '```' > "$t/init.md"
ucm transcript.in-place -C ~/codebase "$t/init.md" > "$t/log" 2>&1 || { cat "$t/log"; exit 1; }
rm -rf "$t"
AS_SVC
fi

# --- config -----------------------------------------------------------------
sudo install -d -o root -g "$SVC" -m 750 /etc/agentmem
if ! sudo test -e /etc/agentmem/agentmem.env; then
  sudo tee /etc/agentmem/agentmem.env >/dev/null <<'ENV'
# Secrets and settings for agentmem.service. root:agentmem 0640.
# The Worker (edge and store): its URL and the SUSWA_TOKEN secret.
SUSWA_URL=
SUSWA_TOKEN=
# Chat model (Phase 4).
ANTHROPIC_API_KEY=
# Local object cache and other state.
SUSWA_STATE=/home/agentmem/state
# The main term on branch deploy/agentmem (the unit's default is below).
#SUSWA_MAIN=.suswa.harness.main
ENV
  sudo chown root:"$SVC" /etc/agentmem/agentmem.env
  sudo chmod 640 /etc/agentmem/agentmem.env
fi

# Keys added after the file was first written. Existing values are kept.
env=/etc/agentmem/agentmem.env
# Settings were named AGENTMEM_* before the project became suswa.
sudo sed -i -E 's/^(#?)AGENTMEM_/\1SUSWA_/; s/=\.agentmem\./=.suswa./' "$env"
add_key() { sudo grep -qE "^#?$1=" "$env" || printf '%s\n' "$2" | sudo tee -a "$env" >/dev/null; }
add_key ANTHROPIC_MODEL '#ANTHROPIC_MODEL=claude-sonnet-5-5'
add_key HARNESS_PORT 'HARNESS_PORT=8787'
add_key HARNESS_WEBHOOK_KEY 'HARNESS_WEBHOOK_KEY='
add_key SUSWA_MAIN '#SUSWA_MAIN=.suswa.harness.main'
# Shared secrets are made here, so they never leave the host in the clear.
# The README shows how to pipe them into the Worker's secrets: HARNESS_WEBHOOK_KEY
# is its GROK_WEBHOOK_KEY, and SUSWA_TOKEN is its SUSWA_TOKEN.
for k in HARNESS_WEBHOOK_KEY SUSWA_TOKEN; do
  if sudo grep -qE "^$k=\$" "$env"; then
    v=$(openssl rand -hex 32)
    sudo sed -i "s/^$k=\$/$k=$v/" "$env"
    unset v
  fi
done

# --- service ----------------------------------------------------------------
sudo tee /etc/systemd/system/agentmem.service >/dev/null <<'UNIT'
# Managed by deploy/setup-host.sh
[Unit]
Description=agentmem harness
After=network-online.target
Wants=network-online.target

[Service]
User=agentmem
Group=agentmem
WorkingDirectory=/home/agentmem
EnvironmentFile=/etc/agentmem/agentmem.env
# Runs whatever deploy.sh last made live on the branch deploy/agentmem.
# SUSWA_MAIN is the main term's name there; set it in agentmem.env.
Environment=SUSWA_MAIN=.suswa.harness.main
ExecStart=/usr/local/bin/ucm -c /home/agentmem/codebase run deploy/agentmem:${SUSWA_MAIN}
Restart=on-failure
RestartSec=5
# No NoNewPrivileges: the shell tool needs `sudo -u agentmem-tools`.
ProtectSystem=full
PrivateTmp=true
MemoryMax=2G

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload

echo "ucm: $(sudo -iu "$SVC" ucm --version)"
echo "setup done; service unit installed (not enabled)"
