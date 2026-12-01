# hive5-core on Linux (systemd user service)

For a **server / VPS** (a dedicated `hive5` system user, a system service, one-time token
pairing), use `https://hive5.run/runner.sh` instead: see [`docs/RUNNER-VPS.md`](../../docs/RUNNER-VPS.md).

`hive5-core.service` runs Hive5 Core as a **user** service: sessions run as you, with your
`~/.claude` login, your git credentials and your repositories (docs/HIVE5-CORE.md §2, §10).

## Install

```sh
# 1. the binary (release archive `hive5-core-x86_64-unknown-linux-gnu`, or a local build)
install -Dm755 hive5-core ~/.local/bin/hive5-core

# 2. pair the machine with a Hive5 server (headless device-code flow, §10.2), optional
~/.local/bin/hive5-core pair --server https://hive.example.com --name "$(hostname)"

# 3. the unit
install -Dm644 packaging/linux/hive5-core.service ~/.config/systemd/user/hive5-core.service
systemctl --user daemon-reload
systemctl --user enable --now hive5-core

# 4. headless machines: keep user services running without a login session
loginctl enable-linger "$USER"
```

Check it: `systemctl --user status hive5-core`, logs: `journalctl --user -u hive5-core -f`
(the daemon also writes `~/.local/state/hive5-core/logs/daemon.log`), CLI: `hive5-core status`.

## Behaviour

- `ExecStart=hive5-core daemon --foreground --runner`: state dir `~/.local/state/hive5-core`
  (`$XDG_STATE_HOME`), socket `$XDG_RUNTIME_DIR/hive5-core/hive5-core.sock` (§2.3). The runner
  connects only when `runner.json` is enabled (after `hive5-core pair` / the desktop app).
- **Stop drains**: `ExecStop` asks `server stop --drain --timeout 60` and waits for the daemon to
  exit; running agent turns get up to 60 s to finish, the rest end `interrupted` (§8.3).
  `TimeoutStopSec=90`, `KillMode=mixed` (only the daemon gets SIGTERM; it stops its children).
- **Restart policy**: `Restart=on-failure`, `RestartSec=5s`, at most 10 starts in 5 minutes. Exit
  codes 2 (usage), 3 (another instance owns the state dir) and 4 (runner token rejected: pair
  again) do not restart.
- `PATH` is `~/.local/bin:~/.npm-global/bin:/usr/local/bin:/usr/bin:/bin`. If `claude` lives
  elsewhere (nvm, a custom prefix), set `"claudePath"` in `~/.local/state/hive5-core/config.json`
  or add a drop-in.

## Customize with a drop-in

`systemctl --user edit hive5-core` and, for example:

```ini
[Service]
ExecStart=
ExecStart=/opt/hive5-core/bin/hive5-core daemon --foreground --runner --workspace-root %h/src
Environment=PATH=%h/.nvm/versions/node/v26.0.0/bin:%h/.local/bin:/usr/local/bin:/usr/bin:/bin
```

(`ExecStop` uses `~/.local/bin/hive5-core`; override it as well when the binary lives elsewhere.)

Upgrade: replace the binary, then `systemctl --user restart hive5-core` (stop drains first).
