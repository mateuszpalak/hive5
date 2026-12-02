# Runner on a VPS

A Linux server (a VPS, a build box, a home server) can run Hive5 agents as a **device runner**:
`hive5-core` runs there as a system service, connects out to your Hive5 server over `/ws/runner`
and starts Claude Code sessions in checkouts on that machine. One command installs and pairs it
(PLQ-506, D48). The protocol is in [`HIVE5-CORE.md`](HIVE5-CORE.md) §10. To run the Hive5 *server*
itself on a VPS, see [`SELF-HOSTING.md`](SELF-HOSTING.md#one-command-on-a-vps)
(`curl -fsSL https://hive5.run/server.sh | sudo sh`, published image + `compose.yml`).

## Requirements

- **Linux** on x86_64 or aarch64 with **systemd** (Debian, Ubuntu, Fedora and others; the
  `hive5-core` binary is static, so the distribution does not matter), root access (`sudo`).
- **Network reach to the Hive5 server**: the runner only connects *out* (HTTPS + WebSocket), nothing
  listens on the VPS. Either the server is on the internet over HTTPS, or both machines are in the
  same private network, e.g. **Tailscale** (`--server http://hive:3560` or the MagicDNS name).
- **Claude Code CLI**, installed for the `hive5` user and **logged in once as that user** (the
  sessions run as `hive5`, with its `~/.claude` login, and the usage is billed to that account).
- **git** (agents commit in the checkouts) and **bubblewrap** (`bwrap`: each agent session runs in
  a sandbox where only its checkout is writable; without it sessions run unsandboxed and the
  installer says so). `--install-deps` installs git and bubblewrap with apt-get / dnf and the
  Claude Code CLI for the `hive5` user; without it the installer only explains what is missing.
- For bubblewrap, unprivileged user namespaces: on by default on Debian 11+, Fedora and Ubuntu
  (Ubuntu 24.04+ allows them for `bwrap` through its AppArmor profile).

## Install and pair

1. In Hive5, an org admin creates a one-time pairing token (Settings → Devices, PLQ-507; until then
   the API: `POST /api/runners/pairing-tokens` with `{"name": "build-vps"}`). It is valid for
   15 minutes (up to 60) and works once.
2. On the VPS:

   ```sh
   curl -fsSL https://hive5.run/runner.sh -o runner.sh
   printf '%s' 'hive_rpt_…' | sudo sh runner.sh --server https://hive.example.com --token-stdin \
     --project <projectId>=/var/lib/hive5/repos/<repo>
   ```

   Without a token it pairs interactively: `curl -fsSL https://hive5.run/runner.sh | sudo sh -s --
   --server https://hive.example.com` prints a code that you confirm in Settings → Devices.
3. Log in to Claude Code as the service user, once: `sudo -iu hive5 claude` (then `/login`).
4. Clone the repositories the agents should work in as `hive5` (for example into
   `/var/lib/hive5/repos/`, with the user's own git credentials or a deploy key) and map them to
   Hive5 projects: `--project <projectId>=/path` (or `--repo <repoId>=/path` for a project's other
   repositories) when you run the installer again, or in the Hive5 app.

The device appears in Settings → Devices, owned by the admin who created the token. It is not a
`my-device` target unless the token said so (`useAsMyDevice`): agents run there when their run
target is that device (`device:<id>`), and the owner can share it with other members.

### What the installer does

- downloads `hive5-core` for the machine's architecture from `https://hive5.run/download/core/`
  and checks its SHA-256 against the release's `SHA256SUMS` (`--binary FILE` installs a local one);
- creates the system user `hive5` (home `/var/lib/hive5`, state `/var/lib/hive5/core`, checkouts
  `/var/lib/hive5/repos`) and `config.json` with `"sandbox": "auto"` (bubblewrap where it works);
- pairs: the token goes from stdin through a pipe to `hive5-core pair --token-file -`, so it is
  never in a command line, a file or the output; the device token is stored in
  `/var/lib/hive5/core/runner.token` (0600, `hive5`);
- writes `/etc/systemd/system/hive5-runner.service` (runs as `hive5`, after `network-online.target`,
  `Restart=on-failure` except for exit codes 2/3/4, a draining stop, and sandboxing options that
  keep bubblewrap working: `NoNewPrivileges`, an empty capability set, `ProtectSystem=full`,
  `PrivateTmp`, `ProtectControlGroups`, `ProtectKernelModules`, `RestrictSUIDSGID`, address
  families limited to unix / IPv4 / IPv6 / netlink), enables and starts it, prints its status.

### Token options

`--token-stdin` (best: also what an SSH automation uses), `--token-file FILE`, the environment
variable `HIVE5_PAIRING_TOKEN`, or `--token TOKEN` (visible in the process list and the shell
history while it runs; the token is single use and short-lived, but prefer the others).

## Upgrade, re-run, uninstall

- Running the installer again is safe: it upgrades the binary when a newer release is published,
  keeps an existing pairing (`--repair` pairs again; an unused token just expires), updates the
  mappings and restarts the service only when something changed.
- `sudo sh runner.sh --upgrade`: only the binary (and the unit), then a restart. A restart drains:
  running agent turns get up to 60 s.
- `sudo sh runner.sh --uninstall`: stops and removes the service and the binary; the pairing,
  sessions and checkouts in `/var/lib/hive5` stay (installing again reuses the pairing).
  `--uninstall --purge` also deletes `/var/lib/hive5` and the `hive5` user; remove the device in
  Settings → Devices as well.

Status: `systemctl status hive5-runner`, logs: `journalctl -u hive5-runner -f` (and
`/var/lib/hive5/core/logs/`), sessions: `sudo -u hive5 HIVE5_CORE_STATE_DIR=/var/lib/hive5/core hive5-core ls`.

## For automation (PLQ-507 "Add VPS")

The Settings → Devices flow runs the same script, non-interactively:

1. `POST /api/runners/pairing-tokens {"name": "<device name>", "ttlMinutes": 15}` (admin session)
   → `{token, id, expiresAt}`.
2. Over SSH (key auth, a user with passwordless sudo or root), the token on stdin:

   ```sh
   printf '%s' "$TOKEN" | ssh -T user@vps \
     'curl -fsSL https://hive5.run/runner.sh -o /tmp/hive5-runner.sh && sudo -n sh /tmp/hive5-runner.sh --server https://hive.example.com --token-stdin'
   ```

   or show it as a copy-paste one-liner:
   `curl -fsSL https://hive5.run/runner.sh | sudo HIVE5_PAIRING_TOKEN=hive_rpt_… sh -s -- --server https://hive.example.com`.
3. Exit codes: 0 installed (and paired), 1 error, 2 usage, 4 the token was rejected (expired, used
   or revoked: mint a new one). The device then shows up online through `runner.device.changed`.

### From the desktop app (PLQ-533)

The desktop app does step 2 itself through the system `ssh` (`apps/desktop/src-tauri/src/vps.rs`,
`platform.vps` in the web app): `vps_probe` shows the host key fingerprints (`ssh-keyscan`), the
user confirms one, `vps_trust_host` stores exactly that key in `<app data>/ssh/known_hosts`
(host names not hashed, mode 0600), and `vps_install_runner` connects with `BatchMode=yes`,
`StrictHostKeyChecking=yes` and that file plus `~/.ssh/known_hosts`. The pairing token and an
optional Tailscale auth key (`tskey-auth-…`, joined with `tailscale up --auth-key=file:/dev/stdin`
before the runner is installed) travel on ssh's stdin, never in an argv. Root comes only from
`sudo -n`; when sudo wants a password the app stops with `sudoPasswordRequired` and shows the
copy-paste command instead. `tailscale_status` lists the machines of the local tailnet from
`tailscale status --json`, without a Tailscale account in Hive5.
