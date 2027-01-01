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
  `http://` works only on such a private network (D165). For an unencrypted public address, pair by
  hand as the `hive5` user with `hive5-core pair --server URL --insecure`; a runner that was already
  paired with one stops connecting after the update until `hive5-core runner --no-start --insecure`
  accepts it (then restart the service). HTTPS is the better fix.
- **Claude Code CLI**, installed for the `hive5` user and **logged in once as that user** (the
  sessions run as `hive5`, with its `~/.claude` login, and the usage is billed to that account).
  Log in with the account of the person who owns the device: under D60 the device runs only its
  owner's runs, so its login is the payer's own (D9).
- **git** (agents commit in the checkouts) and **bubblewrap** (`bwrap`: each agent session runs in
  a sandbox where only its checkout is writable). Where it does not work, the installer refuses a
  new runner and the runner refuses its jobs (D156), unless you accept the risk with
  `--allow-unsandboxed`. `--install-deps` installs git and bubblewrap with apt-get / dnf and the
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

   **Without any secret** (PLQ-586, the default of "Add server (VPS)" in the browser and of the
   host card): `curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --server
   https://hive.example.com [--name N]` starts the device-code pairing (`HIVE5-CORE.md` §10.2)
   and prints an **"Approve in Hive5"** link and a short code. Open the link signed in to Hive5
   (or type the code into the dialog that showed the command), check the name, system and
   requesting address, retype the code when you came through the link, and approve: the machine
   becomes **your** device. Approved from the dialog or card that showed the command, it is also
   your `my-device` target (`useAsMyDevice`, you just ran the command yourself); approved through
   the link or Settings → Devices → "Pair with a code" alone, "Use it as my device" is off by
   default (someone could talk you into typing their code).
   The link uses the public address of the server (`server.sh --url`); without one it uses the
   `--server` address of the command.
   Neither the command nor the code is a secret: approving needs a signed-in person, codes expire
   after 10 minutes, and runner.sh waits for the approval. The one-time token stays as an explicit
   fallback ("Use a one-time token instead") for a machine where nobody can open the link, and for
   joining a tailnet (the auth key must travel with the token).
3. Log in to Claude Code on the device, once: "Log in to Claude" in Hive5 (the host card, or
   Settings → Devices for your own online device; D64, PLQ-589, feature `provider_login`) starts the login
   on the device through a runner job; you open claude.ai and paste the code it shows into Hive5.
   The credentials are created and stay on the device (D60). In a terminal instead:
   `sudo -iu hive5 claude` (then `/login`).
4. Clone the repositories the agents should work in as `hive5` (for example into
   `/var/lib/hive5/repos/`, with the user's own git credentials or a deploy key) and map them to
   Hive5 projects: `--project <projectId>=/path` (or `--repo <repoId>=/path` for a project's other
   repositories) when you run the installer again, or in the Hive5 app.

The device appears in Settings → Devices, owned by the admin who created the token (with
device-code pairing: owned by the person who approved the code). It is not a `my-device` target
unless the token or the confirmation said so (`useAsMyDevice`, also switchable later in Settings →
Devices): agents run there when their run target is that device (`device:<id>`), or when it is
the owner's preferred device (Settings → Devices → "Make preferred"). Under D60 a device runs only
its owner's runs: it cannot be shared with other members (PLQ-573). A team VPS on which every
member runs under their own uid with their own provider login is a later step (D60, option c3).

**Unattended starts.** Event, schedule and webhook starts of a workflow or automation run on
the author's runner chosen in its settings, and only where the sandbox works (bubblewrap here)
together with the network restriction (D60, PLQ-574). Install
bubblewrap (`--install-deps`) on a VPS that should take them.

### What the installer does

- downloads `hive5-core` for the machine's architecture from `https://hive5.run/download/core/`
  and checks its SHA-256 against the release's `SHA256SUMS` (`--binary FILE` installs a local one);
- creates the system user `hive5` (home `/var/lib/hive5`, state `/var/lib/hive5/core`, checkouts
  `/var/lib/hive5/repos`) and `config.json` with `"sandbox": "auto", "required": true` (bubblewrap, and no
  job without it; `--allow-unsandboxed` on a machine where it does not work writes
  `"required": false`);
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
4. Pick the device as the runner (or `my-device`). The server itself runs no agents (D60, D146).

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

In the **desktop app** the card installs over SSH instead (PLQ-584, D64 b1), with the same path as
"Add server (VPS)": the SSH address is filled in from the server address (the host name, without
the web port; empty for a server on this computer), you confirm the host key fingerprint, and the
app runs `runner.sh --token-stdin --install-deps` with the one-time token on ssh's stdin. Nothing to
copy, and the token is never shown. It needs key login and root or passwordless sudo; when sudo
wants a password, or SSH does not work, the card offers the command above (D64 e1: the app never
asks for a sudo password). While hive5.run does not serve `runner.sh` or `hive5-core` yet
(PLQ-579), the install stops with "could not download the runner installer" before the token is
used; the command fails the same way, so try again once they are published.

The desktop app reads the setup token for the first admin over SSH the same way (PLQ-585,
[`SELF-HOSTING.md`](SELF-HOSTING.md#one-command-on-a-vps)).

**Set up by the server installer, claimed with one click (PLQ-590, D64 2b, extends D48).** On a new
install `server.sh` runs this installer itself with the host secret on stdin:

```sh
printf '%s\n' "$HOST_SECRET" | sh runner.sh --server http://127.0.0.1:3000 --host-secret-stdin --install-deps
```

`--host-secret-stdin` stores the secret in `/var/lib/hive5/core/host.secret` (0600, user
`hive5`) and the server address in `host-claim.conf`, skips the pairing, and writes the unit with
`ExecStart=/usr/local/lib/hive5/hive5-host-claim`. That helper (same hardened unit, user `hive5`)
asks `POST /api/runners/host/poll` every 10 seconds with the secret in curl's config on stdin
(never an argv or the journal). When the server's first admin clicks "Run my agents on this
host", the next answer carries a one-time pairing token; the helper pairs with it
(`hive5-core pair --token-file -`), deletes the secret and starts the daemon, now the admin's own
device. "Remove the host runner" in Hive5 makes the helper delete the secret and stop (exit 4,
no restart); remove the files with `--uninstall --purge`. Running this installer again with a
pairing token (or a device code) pairs the host the usual way and deletes an unused host secret.
`journalctl -u hive5-runner` shows the helper's state without the secret.

## Upgrade, re-run, uninstall

- Running the installer again is safe: it upgrades the binary when a newer release is published,
  keeps an existing pairing (`--repair` pairs again; an unused token just expires), updates the
  mappings and restarts the service only when something changed.
- `sudo sh runner.sh --upgrade`: only the binary (and the unit), then a restart. A restart drains:
  running agent turns get up to 60 s.
- **From the app (PLQ-995, D237):** Settings → Devices shows a newer version and **Update** on a runner
  that has the update helper. The helper comes with `runner.sh`, so an older runner needs one more
  `sudo sh runner.sh --upgrade`. See [below](#updates-from-the-app-plq-995-d237).
- `sudo sh runner.sh --uninstall`: stops and removes the service and the binary; the pairing,
  sessions and checkouts in `/var/lib/hive5` stay (installing again reuses the pairing).
  `--uninstall --purge` also deletes `/var/lib/hive5` and the `hive5` user; remove the device in
  Settings → Devices as well.

Status: `systemctl status hive5-runner`, logs: `journalctl -u hive5-runner -f` (and
`/var/lib/hive5/core/logs/`), sessions: `sudo -u hive5 HIVE5_CORE_STATE_DIR=/var/lib/hive5/core hive5-core ls`.

### Updates from the app (PLQ-995, D237)

The daemon runs without root and cannot replace its own program. `runner.sh` therefore installs a
second, root-owned part, which does one thing: install the newest signed release.

| file | owner | what for |
|---|---|---|
| `/usr/local/lib/hive5/hive5-runner-update` | root | the helper, started by `hive5-runner-update.service` |
| `/usr/local/lib/hive5/release-signing-key.pem` | root | the public key releases are checked with |
| `hive5-runner-update.path` | root | starts the service when `requests/now` appears |
| `/var/lib/hive5-update/requests/` | `hive5` | `now`: the daemon asks for an update; `online`: the process id of a connected daemon |
| `/var/lib/hive5-update/{status,release}` | root | what the helper reports and the installed release |

- **A request carries no data.** The app, the server and an agent can ask for an update, and that is
  all: the address, the key and the program names are in the helper. The worst a false request does is
  install the newest official release.
- **The helper refuses** a release that is older than the installed one, has no valid signature or
  checksum, or says another version than its name.
- **It waits for the agents.** The daemon writes the request only when no run is active, and answers
  `busy` to new runs until the update ends (the server queues them).
- **It goes back.** When the new daemon does not connect to the server within 120 s, the previous program
  returns, and the app says so.
- "Update by itself when nothing runs" is off by default. The server reads the newest release name every
  10 minutes (`https://hive5.run/download/core/LATEST`, only when desktop updates are configured, or
  `HIVE_RUNNER_RELEASE_URL`) and does not repeat a release that failed.
- Log: `journalctl -u hive5-runner-update`.

## For automation (PLQ-507 "Add VPS")

The Settings → Devices flow runs the same script, non-interactively:

1. `POST /api/runners/pairing-tokens {"name": "<device name>", "ttlMinutes": 15}` (admin session)
   → `{token, id, expiresAt}`.
2. Over SSH (key auth, a user with passwordless sudo or root), the token on stdin:

   ```sh
   printf '%s' "$TOKEN" | ssh -T user@vps \
     'd=$(mktemp -d) && curl -fsSL https://hive5.run/runner.sh -o "$d/runner.sh" && sudo -n sh "$d/runner.sh" --server https://hive.example.com --token-stdin; s=$?; rm -rf "$d"; exit $s'
   ```

   or show it as a copy-paste one-liner:
   `curl -fsSL https://hive5.run/runner.sh -o runner.sh && printf '%s\n' hive_rpt_… | sudo sh runner.sh --server https://hive.example.com --token-stdin`
   (the token never becomes an argument of `sudo`, which logs its command line).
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
user confirms one, there and in a native window (D166), `vps_trust_host` stores exactly that key in `<app data>/ssh/known_hosts`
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
shows the copy-paste command instead (D64 keeps this: no sudo passwords in the app). `tailscale_status` lists the machines of the local tailnet from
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

## Releasing hive5-core (maintainers, PLQ-579)

What the installer downloads, and how a new hive5-core reaches it. Settings → Devices → "Add VPS",
the self-host card "Run agents on this server's host" and `runner.sh` without `--binary` all get
the binary this way; nothing else publishes it.

### Where it is published

`https://hive5.run` is the Cloudflare Worker `hive5-landing` (`apps/landing`, `wrangler.toml`).
`runner.sh` itself is a static file of that site (`apps/landing/public/runner.sh`, published by
`npm run landing:deploy`); `/download/*` redirects to GitHub Releases of `mateuszpalak/hive5`
(`apps/landing/src/downloads.ts`, D126): the files of a release are assets of the release
`core-v<release>`, `LATEST` is the asset of the pointer release `core-latest`. `runner.sh` reads:

| URL | content |
|---|---|
| `/download/core/LATEST` | one line: the release name `<crate version>-g<commit>`, e.g. `0.1.0-g1a2b3c4d5e` (cached 60 s) |
| `/download/core/<release>/hive5-core-x86_64-unknown-linux-musl` | static binary for x86_64 (cached as immutable) |
| `/download/core/<release>/hive5-core-aarch64-unknown-linux-musl` | static binary for aarch64 / arm64 (cached as immutable) |
| `/download/core/<release>/SHA256SUMS` | `sha256sum` lines for both binaries (cached as immutable) |

`HIVE5_BASE_URL` points `runner.sh` at another origin (a local mirror in tests).

### How the checksum is checked

`runner.sh` accepts only a release name of the form `<semver>[-<build>]`, downloads the binary
for `uname -m` and `SHA256SUMS` into a temporary directory, takes the one line for that file
(`<64 hex>  hive5-core-<triple>`), compares it with `sha256sum` of the download and stops with
"checksum mismatch ... nothing was installed" when they differ. Then the binary must run
(`--version`) before it replaces `/usr/local/bin/hive5-core`. The checksum guards against a
broken file on the way; the binary and `SHA256SUMS` come from the same origin, so the trust anchor
is the hive5.run domain (HTTPS) and write access to the GitHub releases (D126).

### The signature (D168, D237)

`SHA256SUMS` is signed with an ECDSA P-256 key, and `runner.sh` and the update helper check
`SHA256SUMS.sig` with `openssl dgst -sha256 -verify` against the public key inside `runner.sh`.

- **The owner creates the key once**, on their own computer: `packaging/core/create-signing-key.sh`. The
  private key stays in `~/.hive5-release/core-signing-key.pem`, protected with a password. It never goes
  into the repository or to GitHub. The script writes the public key into `runner.sh`.
- `packaging/core/release.sh` signs before it publishes and refuses to publish without a matching key.
- **Order:** publish a signed release first, then deploy the landing page. An installer with a key refuses
  the releases from before it.
- Until `runner.sh` has a key, it checks the checksum only and does not install the update helper.
- A lost key means that every runner needs one manual run of an installer with a new key.

`runner.sh` itself comes from hive5.run, so on the first installation the signature protects against a
changed GitHub release, not against a changed landing page. Later updates use the key and the helper that are
on the machine already, so they are protected from both. The Arch package (`install.sh`) has no signature yet.

### Versions

- The version lives in `crates/hive5-core/Cargo.toml` (mirrored in `Cargo.lock` and
  `schema/hive5-core.openrpc.json`, which a test compares). Bump the minor version whenever the
  runner protocol or the daemon's JSON-RPC gains something a server or the desktop relies on.
  0.1.0 is the first release (D90): it already has everything the server and the desktop use today
  (the D60 features, `provider_login`, `resume_window`, `private_retention`, `maxConcurrentRuns`
  in `runner.status`); the next protocol change makes it 0.2.0.
- A bump matters beyond the label: a starting daemon (and the desktop app) reuses a running
  hive5-core whose version is the same or newer (`process.rs` `take_over`, `HIVE5-CORE.md` §12),
  so without a bump a new sidecar keeps an old daemon running.
- The server does not compare version numbers: it uses what the device announces in its hello
  (`RUNNER_FEATURES`). A device without a D60 feature gets "update the Hive5 app" answers (the
  judge: `device_outdated`; a result review: an error naming the older version), and Settings →
  Devices shows "runner <version>" from the hello.
- The desktop sidecar is built from `crates/hive5-core` at the commit of the desktop build
  (`scripts/build-core-sidecar.ts`, `.github/workflows/release.yml`, `packaging/arch/release.sh`),
  so it always has the crate version of that commit. A desktop device gets a new hive5-core only
  with a new desktop build; bump the desktop version (`apps/desktop/package.json`,
  `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`) when the sidecar changes.

### Who builds and how

The owner (or a maintainer with the Cloudflare account), on a Linux machine with Docker and a
logged-in Wrangler (`npx wrangler login` or `CLOUDFLARE_API_TOKEN`), from a clean checkout of
`origin/main` after the change is merged. Not GitHub Actions: `.github/workflows/release.yml`
(a `v*` tag or a manual run) builds the desktop bundles and attaches glibc `hive5-core-<triple>.tar.gz`
archives to a draft GitHub release; it does not write the R2 files `runner.sh` reads.

```bash
cd ~/plq/hive && git fetch origin && git checkout --detach origin/main
# 1. build both architectures (one container, no emulation needed) and check them,
#    into ~/plq/hive-dist/core/<release>/ and ~/plq/hive-dist/core/LATEST
sg docker -c 'packaging/core/release.sh'
# 2. optional: the installer end to end against a throwaway server (never a real one),
#    see apps/landing/README.md
HIVE5_TEST_SERVER=http://127.0.0.1:3591 packaging/core/test-runner-sh.sh ~/plq/hive-dist/core
# 3. publish (gh auth login first): both binaries and SHA256SUMS to the GitHub release
#    core-v<release>, then core/LATEST (release core-latest) last
sg docker -c 'packaging/core/release.sh --upload-only'
# 4. when runner.sh (or anything else in apps/landing) changed since the last deploy
npm run landing:deploy
# 5. check what a VPS will get
curl -fsSL https://hive5.run/download/core/LATEST
curl -fsSL "https://hive5.run/download/core/$(curl -fsSL https://hive5.run/download/core/LATEST)/SHA256SUMS"
curl -fsSL https://hive5.run/runner.sh | head -n 3
```

`release.sh --upload-only` refuses a commit that is not on `origin/main`, a build that is not the
one in `LATEST`, a `.dirty` build and a release name already published with other checksums.

Runners with the update helper offer the new release in Settings → Devices. On older ones run
`sudo sh runner.sh --upgrade` once. Desktop devices update with the desktop app.
