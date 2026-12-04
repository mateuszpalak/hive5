# Runner on a VPS

A Linux server (a VPS, a build box, a home server) can run Hive5 agents as a **device runner**:
`hive5-core` runs there as a system service, connects out to your Hive5 server over `/ws/runner`
and starts Claude Code sessions in checkouts on that machine. One command installs and pairs it
(PLQ-506, D48). The protocol is in [`HIVE5-CORE.md`](HIVE5-CORE.md) §10. To run the Hive5 *server*
itself on a VPS, see [`SELF-HOSTING.md`](SELF-HOSTING.md#one-command-on-a-vps)
(`curl -fsSL https://hive5.run/server.sh | sudo sh`, published image + `compose.yml`).

**One person's runner (D60).** Agents run only on runners their payer owns; the organization
server does not run them. A VPS runner is therefore **one person's** machine: it runs that
person's runs, with that person's provider login. Parts of this are still being built; each
paragraph below says what works today. A self-hosted server registers its own host this way:
[Runner on the server's own host](#runner-on-the-servers-own-host).

## Requirements

- **Linux** on x86_64 or aarch64 with **systemd** (Debian, Ubuntu, Fedora and others; the
  `hive5-core` binary is static, so the distribution does not matter), root access (`sudo`).
- **Network reach to the Hive5 server**: the runner only connects *out* (HTTPS + WebSocket), nothing
  listens on the VPS. Either the server is on the internet over HTTPS, or both machines are in the
  same private network, e.g. **Tailscale** (`--server http://hive:3560` or the MagicDNS name).
- **Claude Code CLI**, installed for the `hive5` user and **logged in once as that user** (the
  sessions run as `hive5`, with its `~/.claude` login, and the usage is billed to that account).
  Log in with the account of the person who owns the device: under D60 the device runs only its
  owner's runs, so its login is the payer's own (D9).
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

The device appears in Settings → Devices, owned by the admin who created the token (with
interactive pairing: owned by the person who confirmed the code). It is not a `my-device` target
unless the token or the confirmation said so (`useAsMyDevice`, also switchable later in Settings →
Devices): agents run there when their run target is that device (`device:<id>`), or when it is
the owner's preferred device (Settings → Devices → "Make preferred"). Under D60 a device runs only
its owner's runs: it cannot be shared with other members (PLQ-573). A team VPS on which every
member runs under their own uid with their own provider login is a later step (D60, option c3).

**Unattended starts.** Event, schedule and webhook starts of a workflow or automation will run on
the author's runner chosen in its settings, and only where the sandbox works (bubblewrap here)
together with the network restriction (D60, PLQ-574; until then they run on the server). Install
bubblewrap (`--install-deps`) on a VPS that should take them.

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
  `PrivateTmp`, `ProtectKernelModules`, `RestrictSUIDSGID`, address families limited to unix /
  IPv4 / IPv6 / netlink; `Delegate=yes` with `HIVE5_CORE_CGROUP=delegated` gives every agent
  session its own cgroup with CPU, memory and pids limits, docs/HIVE5-CORE.md §9.5), enables and
  starts it, prints its status.

### Token options

`--token-stdin` (best: also what an SSH automation uses), `--token-file FILE`, the environment
variable `HIVE5_PAIRING_TOKEN`, or `--token TOKEN` (visible in the process list and the shell
history while it runs; the token is single use and short-lived, but prefer the others).

## Runner on the server's own host

A self-hosted Hive5 server (Docker, [`SELF-HOSTING.md`](SELF-HOSTING.md)) can run agents on the
same machine through a runner installed **on the host, outside Docker** (D60, option h3). On the
host bubblewrap, the seccomp filter and the delegated cgroups work, which they do not inside the
`hive-server` container (`HIVE5-CORE.md` §9.9). This works today with the steps above:

1. Sign in to Hive5 as the person whose runs this host should take (on a one-person install: you).
2. On the host: `curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --server <HIVE_PUBLIC_URL>
   --install-deps`, then confirm the printed code in Settings → Devices as that person with
   Use as "My device" (or mint a one-time token with `useAsMyDevice` as an admin who is that
   person). Use the address people open (`HIVE_PUBLIC_URL`): device jobs call the run tools at
   `<HIVE_PUBLIC_URL>/mcp/run`, so the runner must reach it.
3. `sudo -iu hive5 claude` and log in with that person's own account.
4. Pick the device as the runner (or `my-device`). Until PLQ-575 the server runtime still runs
   agents whose target is `server`; from then it is an opt-in, off by default, for one release.

Hive5 offers this step itself (PLQ-577): right after the first admin is created, and for every admin
without a device of their own, the Dashboard's "Add a device" card has "Run agents on this server's
host" with the command for this server's address. It mints a one-time pairing token for the admin
(`useAsMyDevice`, no code to confirm, PLQ-580) and shows it next to a command that contains no
secret:

```sh
curl -fsSL https://hive5.run/runner.sh -o runner.sh && printf 'Pairing token: ' && read -r HIVE5_TOKEN \
  && printf '%s\n' "$HIVE5_TOKEN" | sudo sh runner.sh --token-stdin --server <HIVE_PUBLIC_URL> --install-deps; unset HIVE5_TOKEN
```

The person pastes the token when asked; `read` and `printf` are shell builtins, so the token is in
neither the shell history nor a process's arguments. Once the host is online the card shows step 3
and turns to "Signed in" when the host reports its Claude login (on connect and every 15 minutes;
`sudo systemctl restart hive5-runner` reports it at once). An expired or used token gets a new
command.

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
   or revoked: mint a new one), 5 joining the tailnet failed. The device then shows up online
   through `runner.device.changed`.

`POST /api/runners/install-command {name?, ttlMinutes?, useAsMyDevice?, serverUrl?, tailscale?:
{tags?, expiryMinutes?}}` (PLQ-532, org admin) does step 1 and builds step 2: it mints the same
one-time pairing token (and, with `tailscale`, a one-time Tailscale auth key, see below) and
answers `{command, args, scriptUrl, pairingToken, tailscaleAuthKey}`. `command` is the copy-paste
one-liner; `args` (`RunnerInstallArgs` in `packages/contracts/src/runner-install.ts`) is the same
invocation as data, and the helpers there (`runnerInstallStdinFlags` + `runnerInstallStdin`)
turn it into the SSH form with the secrets on stdin (the token line, then the auth key line).
The secrets are in that answer once; Hive5 keeps only the token's HMAC and never the auth key.

**Where the secrets go.** The copy-paste command puts the token and the auth key into `sudo`'s
environment assignments: they stay in that shell's history and, while the installer runs, other
local users can see them in the process list. Both are single use and short-lived (15 minutes /
1 hour), which is accepted for a command pasted into a fresh server. Automation sends them on
stdin, where nothing else on the machine sees them. `runner.sh` hands the auth key to
`tailscale up --auth-key=file:…` through a root-only temporary file, never as an argument.

### From the desktop app (PLQ-533)

The desktop app does step 2 itself through the system `ssh` (`apps/desktop/src-tauri/src/vps.rs`,
`platform.vps` in the web app): `vps_probe` shows the host key fingerprints (`ssh-keyscan`), the
user confirms one, `vps_trust_host` stores exactly that key in `<app data>/ssh/known_hosts`
(host names not hashed, mode 0600), and `vps_install_runner` connects with `BatchMode=yes`,
`StrictHostKeyChecking=yes` and that file plus `~/.ssh/known_hosts`. Its install arguments are
the `args` of the install command (`RunnerInstallArgs`, checked with `runnerInstallArgsSchema` in
the web app and again in Rust). The remote script checks for `curl` and `sudo -n`, downloads
`runner.sh` and runs it with the flags of `runnerInstallStdinFlags` (`--server`, `--name`,
`--token-stdin` and, with an auth key, `--tailscale-auth-key-stdin`): the pairing token and the
optional Tailscale auth key travel on ssh's stdin and on to `runner.sh`'s stdin, never in an argv,
and `runner.sh` joins the tailnet itself (exit 5 → `tailscaleJoinFailed`). Without
`--install-deps`, Tailscale must already be installed on the VPS when an auth key is used. The
desktop accepts `http://` for the server only on a private network (tailnet, private or loopback
addresses, single-label and `.internal` / `.local` / `.lan` / `.home.arpa` names). Root comes
only from `sudo -n`; when sudo wants a password the app stops with `sudoPasswordRequired` and
shows the copy-paste command instead. `tailscale_status` lists the machines of the local tailnet from
`tailscale status --json`, without a Tailscale account in Hive5.

## Tailscale (PLQ-532, D51)

With Tailscale, the VPS needs no public port and the Hive5 server can stay inside the tailnet.
The integration is **opt-in and off by default**; an org admin connects it (Settings →
Integrations → Tailscale, API `PUT /api/runners/tailscale`):

- **Credentials:** an **OAuth client** (preferred; client ID + `tskey-client-…` secret) or an
  **API key** (`tskey-api-…`, it acts with the full rights of the person who made it and expires
  after at most 90 days). The secret is sealed on the server (AES-256-GCM, key derived from
  `SESSION_SECRET`; rotating it means connecting again) and never returned, logged or shown. The
  tailnet defaults to `-` (the credential's own tailnet).
- **Scopes** for the OAuth client: `devices:core:read` (the device list, required) and, only if
  Hive5 should create auth keys for new runners, `auth_keys` with the tag(s) below. Hive5 calls
  only `https://api.tailscale.com` (device list, OAuth token, auth keys).
- **Device list** (`GET /api/runners/tailscale/devices`): name, MagicDNS name, tailnet addresses,
  OS, online / last seen and tags, so "Add VPS" picks a machine instead of typing an address.
- **Auth keys** (`POST /api/runners/tailscale/auth-keys` or `tailscale` in the install command):
  single use (`reusable: false`), not ephemeral, pre-authorized, valid for 1 hour (5-60 minutes),
  tagged `tag:hive5-runner` unless the admin picks other tags. Shown once, never stored.
  `runner.sh --tailscale-auth-key-stdin` (or `-file`, `HIVE5_TAILSCALE_AUTH_KEY`) joins the
  tailnet before pairing; a machine that is in a tailnet already keeps it and ignores the key.
  `--install-deps` installs Tailscale with its official script when it is missing.

Suggested tailnet policy: the OAuth client may only mint keys for the runner tag, and runners may
only reach the Hive5 server (they connect out; nothing needs to reach them). Replace
`tag:hive5-server` with how your Hive5 server is identified (a tag or its address) and adjust the
owners:

```jsonc
{
  "tagOwners": {
    // the OAuth client is created with this tag, so it may mint keys for it
    "tag:hive5-runner": ["autogroup:admin"],
    "tag:hive5-server": ["autogroup:admin"]
  },
  "grants": [
    // runners reach the Hive5 server's HTTPS / API port only
    { "src": ["tag:hive5-runner"], "dst": ["tag:hive5-server"], "ip": ["tcp:443", "tcp:3560"] },
    // admins may SSH to runners (the desktop's "Add VPS" over SSH)
    { "src": ["autogroup:admin"], "dst": ["tag:hive5-runner"], "ip": ["tcp:22"] }
  ]
}
```

A tagged device has no user identity and its node key does not expire by default (Tailscale's
rule for tagged devices); remove it in the Tailscale admin console and in Settings → Devices when
the VPS goes away.
