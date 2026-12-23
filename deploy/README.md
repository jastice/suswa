# suswa host (option A)

This deploys the hosted harness, an earlier shape of suswa. To run suswa on your
own machine, which is how it runs now, see the [main README](../README.md).

The project was called agentmem when this host was set up. The host's users,
paths, service and `deploy/agentmem` branch keep that name, as do the Worker,
its bucket and its queue. The settings are now `SUSWA_*`: before the next
deploy, rerun `setup-host.sh` (it renames them in the env file) and set the
Worker's `SUSWA_TOKEN` secret.

The harness runs on a small Ubuntu 24.04 x86_64 host. The commands below reach
it as `$SUSWA_HOST` (`user@host`, a user with sudo):

```sh
export SUSWA_HOST=user@host
```

| Script | What it does |
|---|---|
| `setup-host.sh` | Users, packages, UCM, sudo rule, env file, the live codebase, the systemd unit. Idempotent: `ssh "$SUSWA_HOST" 'bash -s' < setup-host.sh`. |
| `deploy.sh <target> <name>` | Syncs a `unison_binary` target's hashes into the live codebase as branch `deploy/<name>`. Also `--log`, `--rollback`, `--reset`, `--status`. |

## Deploying

The host codebase holds one project, `deploy`, with a branch per program. It
contains only what deploys brought in, not a copy of the repo codebase.

1. `bazel build` makes the target's slice: an empty branch with only the main
   term aliased, exported by `sync.to-file`. It holds that term and
   everything it depends on, and nothing else (51 KB for the platform probe).
2. The slice goes to the host, and `sync.from-file <slice> /<name>` imports
   it. Hashes the codebase already has cost nothing, and the branch moves to
   the slice's state in one step.
3. Programs run from the codebase: `ucm -c ~/codebase run deploy/<name>:.<main>`.
   A running process keeps its code. For `<name>` = `agentmem` the script
   restarts `agentmem.service` if it's enabled.

Nothing is deleted on the host, so every earlier state stays in the database.
`deploy.sh --log <name>` shows the branch reflog, `--rollback <name>` resets to
the entry before the current one, and `--reset <name> '#ns'` resets to any
entry. Imports, runs and resets can happen while a program runs from the same
codebase (tested). Deploys take a lock (`~/state/deploy.lock`).

```sh
./deploy.sh platform_probe platform
ssh "$SUSWA_HOST" 'sudo -iu agentmem ucm -c ~/codebase run deploy/platform:.suswa.probe.platform.main'
```

The platform probe runs the `suswa.posix` tests and the libsodium secretbox
checks, and exits non-zero if any fail.

## Layout on the host

| Path | What |
|---|---|
| user `agentmem` | Runs the harness. Password locked, no sudo except running commands as `agentmem-tools`. |
| user `agentmem-tools` | Runs the agent's shell tool (`sudo -u agentmem-tools …`). No login shell, no sudo, can't read `/home/agentmem`. |
| `/opt/ucm/2.0.2`, `/usr/local/bin/ucm` | UCM, the same pin and checksum as `rules_unison`. |
| `/home/agentmem/codebase` | The live codebase. Change it only through `deploy.sh`. |
| `/home/agentmem/state` | The local object cache and other state (`SUSWA_STATE`). |
| `/etc/agentmem/agentmem.env` | Secrets, `root:agentmem 0640`. The setup script writes empty keys once and never overwrites the file. |
| `agentmem.service` | `ucm -c ~/codebase run deploy/agentmem:${SUSWA_MAIN}` as `agentmem`. `SUSWA_MAIN` defaults to `.suswa.harness.main`, and the env file can override it. Installed but not enabled. |

`libsodium23` and `libsodium-dev` are installed. unisodium's `loadSystem` needs the unversioned
`libsodium.so` from the latter. `sqlite3` is installed too.

## Going live

The secrets the host and the Worker share are generated on the host by
`setup-host.sh` and piped into `wrangler secret put` below. They never show on
screen or in chat: `HARNESS_WEBHOOK_KEY` (the Worker's `GROK_WEBHOOK_KEY`) and
`SUSWA_TOKEN`.

1. **Tunnel.** In the Cloudflare dashboard (Zero Trust, Networks, Tunnels),
   create a `cloudflared` tunnel. Give it a public hostname, say
   `agentmem-hook.<your domain>`, with service `HTTP` and URL
   `127.0.0.1:8787`. Then install it on the host with its token:
   ```sh
   ssh -t "$SUSWA_HOST" 'sudo cloudflared service install <tunnel token>'
   ```
2. **Worker.** In `worker`, follow its README up to the
   secrets. Then set these four from the host and the tunnel:
   ```sh
   get() { ssh "$SUSWA_HOST" "sudo sed -n 's/^$1=//p' /etc/agentmem/agentmem.env"; }
   get SUSWA_TOKEN      | npx wrangler secret put SUSWA_TOKEN
   get HARNESS_WEBHOOK_KEY | npx wrangler secret put GROK_WEBHOOK_KEY
   printf 'https://agentmem-hook.<your domain>/turn' | npx wrangler secret put GROK_WEBHOOK_URL
   npx wrangler deploy
   ```
   `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` are set as the Worker
   README says. So is Telegram's `setWebhook`.
3. **Host settings.** Set `SUSWA_URL` to the Worker's URL (no trailing
   slash) and `ANTHROPIC_API_KEY`:
   ```sh
   ssh -t "$SUSWA_HOST" 'sudo -e /etc/agentmem/agentmem.env'
   ```
4. **Harness.** Deploy it, then start and enable the service:
   ```sh
   ./deploy.sh harness agentmem
   ssh "$SUSWA_HOST" 'sudo systemctl enable --now agentmem; journalctl -u agentmem -n 20'
   ```
5. **Check.** `curl https://agentmem-hook.<your domain>/health` returns
   `{"ok":true}`. A Telegram message to the bot shows a `replied` line in
   `journalctl -u agentmem -f`.
