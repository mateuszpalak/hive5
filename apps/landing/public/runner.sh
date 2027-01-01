#!/bin/sh

print_help() {
  cat <<'HELP'
Hive5 runner installer for Linux servers (https://hive5.run/runner.sh), PLQ-506.

Installs hive5-core as a headless runner (a systemd system service running as the user
`hive5`) and pairs it with a Hive5 server, so agents can work on this machine.

  # pair with a one-time token (Settings -> Devices, or POST /api/runners/pairing-tokens):
  curl -fsSL https://hive5.run/runner.sh -o runner.sh
  printf '%s' "$TOKEN" | sudo sh runner.sh --server https://hive.example.com --token-stdin

  # or without any secret (device code, PLQ-586): it prints an "Approve in Hive5" link and a
  # code; a person signed in to Hive5 approves it and the machine becomes their device:
  curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --server https://hive.example.com

  # join a tailnet first with a one-time Tailscale auth key, then pair (PLQ-532):
  printf '%s\n%s\n' "$TOKEN" "$TS_KEY" | sudo sh runner.sh --server https://hive.example-a.ts.net \
    --token-stdin --tailscale-auth-key-stdin

Options:
  --server URL          the Hive5 server (https://..., or http:// on a private network)
  --token-stdin         read the one-time pairing token (hive_rpt_...) from stdin
  --token-file FILE     read it from FILE
  --token TOKEN         the token itself (visible in the process list and shell history;
                        prefer --token-stdin, --token-file or HIVE5_PAIRING_TOKEN)
  --host-secret-stdin   (server.sh, PLQ-590) read this server's host secret (hive_host_...) from
                        stdin and install the runner unpaired: it waits in Hive5 as "this
                        server's host" until the server's first admin claims it with one click
                        ("Run my agents on this host"), then pairs as that admin's own device
  --tailscale-auth-key-stdin
                        read a one-time Tailscale auth key (tskey-auth-...) from stdin (the
                        line after the pairing token when --token-stdin is used too) and join
                        the tailnet before pairing; skipped when the machine is in a tailnet
  --tailscale-auth-key-file FILE
                        read it from FILE
  --tailscale-auth-key KEY
                        the key itself (visible in the process list and shell history; prefer
                        --tailscale-auth-key-stdin, -file or HIVE5_TAILSCALE_AUTH_KEY)
  --name NAME           device name (default: the host name; a name set with the token wins)
  --project ID=/path    map a Hive5 project to a local checkout (repeatable)
  --repo ID=/path       map a project repository to a local checkout (repeatable)
  --repair              pair again even when this machine is already paired
  --install-deps        install missing git, bubblewrap and openssl with apt-get / dnf, the Claude
                        Code CLI for the hive5 user and, with an auth key, Tailscale
                        (https://tailscale.com/install.sh); otherwise only explains how
  --upgrade             only update the hive5-core binary and restart the service; after one
                        run of this installer the Hive5 app can do it (Settings -> Devices)
  --uninstall           stop and remove the service and the binary (keeps the pairing and
                        the state in /var/lib/hive5)
  --purge               with --uninstall: also delete /var/lib/hive5 and the hive5 user
  --binary FILE         install this hive5-core binary instead of downloading one
  --no-start            write everything but do not call systemctl (containers, images)
  --allow-unsandboxed   install although the bubblewrap sandbox does not work here: agents can then
                        read and change every file of the service user. Without it a new runner
                        is not installed on such a machine
  --user NAME           service user (default hive5)

Environment:
  HIVE5_PAIRING_TOKEN   the one-time pairing token (instead of --token-*)
  HIVE5_TAILSCALE_AUTH_KEY
                        the one-time Tailscale auth key (instead of --tailscale-auth-key-*)
  HIVE5_BASE_URL        where to download hive5-core from (default https://hive5.run)
  HIVE5_ALLOW_UNSANDBOXED=1
                        the same as --allow-unsandboxed (also for the runner server.sh installs)

Safe to run again: it upgrades the binary when a newer one is published, keeps an existing
pairing (unless --repair), rewrites the unit and restarts the service. The token and the auth
key are never printed; the auth key reaches `tailscale up` as a file only root can read.
Exit codes: 0 ok, 1 error, 2 usage, 4 pairing token rejected, 5 joining the tailnet failed.
Nothing runs until the whole script has been downloaded: all work happens in main(), called on
the last line.
HELP
}

set -eu

main() {
  base_url=${HIVE5_BASE_URL:-https://hive5.run}
  base_url=${base_url%/}

  say() { printf '%s\n' "$*"; }
  warn() { printf 'hive5: warning: %s\n' "$*" >&2; }
  fail() {
    printf 'hive5: %s\n' "$*" >&2
    exit 1
  }
  usage() {
    printf 'hive5: %s (see the options at the top of runner.sh)\n' "$*" >&2
    exit 2
  }

  claim_helper=/usr/local/lib/hive5/hive5-host-claim
  update_helper=/usr/local/lib/hive5/hive5-runner-update
  signing_key_file=/usr/local/lib/hive5/release-signing-key.pem
  update_unit=hive5-runner-update
  update_env=''
  signing_key='-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZOCnwJUPOm1/m3jmE0tJZPOp/+Cv
Ucn/xp4CcFViRYPjZRGk8+LMQ/jul/w/KJyt7FNs1br1XCKrglSLvl/YBg==
-----END PUBLIC KEY-----'
  read_host_secret() {
    if [ "$token_stdin" != 0 ] || [ "$ts_key_stdin" != 0 ]; then
      usage "--host-secret-stdin cannot be combined with another -stdin option"
    fi
    [ -z "$token" ] || usage "--host-secret-stdin pairs without a pairing token: leave the token out"
    [ "$mode" = install ] || usage "--host-secret-stdin goes only with an installation"
    host_secret=$(head -c 4096 | sed -n 1p | tr -d ' \t\r\n')
    [ -n "$host_secret" ] || usage "--host-secret-stdin: no host secret on stdin"
    printf '%s' "$host_secret" | grep -Eq '^hive_host_[A-Za-z0-9_-]{22,190}$' || usage "the host secret must look like hive_host_..."
  }
  store_host_secret() {
    if [ -s "$state/runner.token" ]; then
      say "Hive5: this runner is paired already; the host secret was not stored"
      return 0
    fi
    [ -n "$server" ] || usage "--host-secret-stdin needs --server"
    host_name=${name:-$(hostname 2>/dev/null || echo host)}
    host_name=$(printf '%s' "$host_name" | tr -cd 'A-Za-z0-9._ -' | cut -c1-80)
    (
      umask 077
      printf '%s\n' "$host_secret" >"$state/host.secret.new"
      printf 'server=%s\nname=%s\n' "$server" "${host_name:-host}" >"$state/host-claim.conf.new"
    )
    chown "$svc_user:" "$state/host.secret.new" "$state/host-claim.conf.new"
    chmod 0600 "$state/host.secret.new" "$state/host-claim.conf.new"
    mv -f "$state/host.secret.new" "$state/host.secret"
    mv -f "$state/host-claim.conf.new" "$state/host-claim.conf"
    say "Hive5: stored this host's secret for $server (unpaired; the first admin claims it in Hive5)"
    changed=1
  }
  host_claim_files() {
    host_claim=0
    if [ -s "$state/runner.token" ]; then
      if [ -e "$state/host.secret" ] || [ -e "$state/host-claim.conf" ]; then
        rm -f "$state/host.secret" "$state/host-claim.conf"
        say "Hive5: the runner is paired; removed the unused host secret"
      fi
    elif [ -s "$state/host.secret" ] && [ -s "$state/host-claim.conf" ]; then
      host_claim=1
    fi
    if [ "$host_claim" = 1 ]; then
      mkdir -p "${claim_helper%/*}"
      write_claim_helper >"$tmp/host-claim"
      if ! [ -f "$claim_helper" ] || ! cmp -s "$tmp/host-claim" "$claim_helper"; then
        cp "$tmp/host-claim" "$claim_helper.new"
        chmod 0755 "$claim_helper.new"
        mv -f "$claim_helper.new" "$claim_helper"
        changed=1
      fi
    fi
  }
  write_update_helper() {
    cat <<HELPER
#!/bin/sh
set -eu
umask 022
bin=$bin
bin_dir=${bin%/*}
unit=$unit_name
dir=$update_dir
base_url=$base_url
triple=$triple
svc_user=$svc_user
key_file=$signing_key_file
HELPER
    cat <<'HELPER'
requests=$dir/requests
online_wait=${HIVE5_UPDATE_ONLINE_WAIT:-120}
release=''
rm -f "$requests/now"
work=$(mktemp -d "$dir/work.XXXXXX")
chmod 0755 "$work"
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM

report() {
  printf '{"state":"%s","release":"%s","error":"%s","at":%s,"id":"%s"}\n' "$1" "$release" "${2:-}" "$(date +%s)" "${work##*.}" >"$dir/status.new"
  chmod 0644 "$dir/status.new"
  mv -f "$dir/status.new" "$dir/status"
}
stop_with() {
  echo "hive5-runner-update: $2" >&2
  report failed "$1"
  exit 1
}
fetch() { curl -fsSL --proto "$proto" --proto-redir "$proto" --retry 3 --connect-timeout 15 --max-time 600 "$@"; }
version_of() { printf '%s\n' "$1" | sed -n 's/^\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p'; }
is_older() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }

report updating
case $base_url in
  https://*) proto='=https' ;;
  *) proto='=http,https' ;;
esac
release=$(fetch "$base_url/download/core/LATEST" | head -c 200 | tr -d '\r\n') || release=''
if ! printf '%s\n' "$release" | grep -Eqx '[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z][0-9A-Za-z.]{0,39})?' || printf '%s' "$release" | grep -q '\.\.'; then
  release=''
  stop_with download "could not read the newest release name"
fi
installed=$(head -n 1 "$dir/release" 2>/dev/null | tr -d '\r\n') || installed=''
if [ "$installed" = "$release" ]; then
  echo "hive5-runner-update: hive5-core $release is installed already"
  report done
  exit 0
fi
wanted=$(version_of "$release")
current=$("$bin" --version 2>/dev/null | sed -n 's/^hive5-core \([0-9.]*\).*/\1/p') || current=''
if [ -n "$current" ] && is_older "$wanted" "$current"; then
  stop_with older "$release is older than the installed $current"
fi
report updating

file=hive5-core-$triple
for name in "$file" SHA256SUMS SHA256SUMS.sig; do
  fetch -o "$work/$name" "$base_url/download/core/$release/$name" || stop_with download "could not download $name of $release"
done
openssl dgst -sha256 -verify "$key_file" -signature "$work/SHA256SUMS.sig" "$work/SHA256SUMS" >/dev/null 2>&1 \
  || stop_with signature "the signature of $release is not valid"
expected=$(grep -E "^[0-9a-f]{64}  \\*?$file\$" "$work/SHA256SUMS" | head -n 1 | cut -c1-64) || expected=''
actual=$(sha256sum "$work/$file" | cut -c1-64)
if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then stop_with checksum "the checksum of $file does not match"; fi
cp "$work/$file" "$bin.new"
chmod 0755 "$bin.new"
said=$(runuser -u "$svc_user" -- "$bin.new" --version 2>/dev/null | sed -n 's/^hive5-core \([0-9.]*\).*/\1/p') || said=''
if [ "$said" != "$wanted" ]; then
  rm -f "$bin.new"
  stop_with version "the downloaded program says version '$said', not $wanted"
fi

started_and_online() {
  waited=0
  while [ "$waited" -lt "$online_wait" ]; do
    sleep 1
    waited=$((waited + 1))
    pid=$(systemctl show -p MainPID --value "$unit") || pid=0
    if [ "$pid" != 0 ] && [ -f "$requests/online" ] && [ "$(head -c 20 "$requests/online" 2>/dev/null | tr -cd 0-9)" = "$pid" ]; then return 0; fi
  done
  return 1
}
cp -p "$bin" "$bin_dir/hive5-core.previous.new"
mv -f "$bin_dir/hive5-core.previous.new" "$bin_dir/hive5-core.previous"
rm -f "$requests/online"
mv -f "$bin.new" "$bin"
echo "hive5-runner-update: installed $release, restarting $unit"
systemctl reset-failed "$unit" 2>/dev/null || true
if systemctl restart "$unit" && started_and_online; then
  printf '%s\n' "$release" >"$dir/release.new"
  mv -f "$dir/release.new" "$dir/release"
  echo "hive5-runner-update: $release is running and connected"
  report done
  exit 0
fi
cp -p "$bin_dir/hive5-core.previous" "$bin.new"
mv -f "$bin.new" "$bin"
systemctl reset-failed "$unit" 2>/dev/null || true
systemctl restart "$unit" || true
stop_with start "$release did not start and connect; the previous version is back"
HELPER
  }
  write_signing_key() {
    printf '%s\n' "$signing_key"
  }
  install_file() {
    if [ -f "$2" ] && cmp -s "$1" "$2"; then return 0; fi
    cp "$1" "$2.new"
    chmod "$3" "$2.new"
    mv -f "$2.new" "$2"
  }
  install_update_helper() {
    [ -n "$signing_key" ] && [ -z "$binary" ] || return 0
    mkdir -p "${update_helper%/*}" "$update_dir/requests"
    chown "$svc_user:" "$update_dir/requests"
    chmod 0700 "$update_dir/requests"
    write_update_helper >"$tmp/update-helper"
    install_file "$tmp/update-helper" "$update_helper" 0755
    cat >"$tmp/update-service" <<EOF
[Unit]
Description=Hive5 runner update (installs the newest signed hive5-core)
After=network-online.target

[Service]
Type=oneshot
ExecStart=$update_helper
TimeoutStartSec=30min
PrivateTmp=yes
ProtectHome=yes
NoNewPrivileges=yes
RestrictSUIDSGID=yes
EOF
    cat >"$tmp/update-path" <<EOF
[Unit]
Description=Hive5 runner update, when the runner asks for it

[Path]
PathExists=$update_dir/requests/now
Unit=$update_unit.service

[Install]
WantedBy=multi-user.target
EOF
    install_file "$tmp/update-service" "/etc/systemd/system/$update_unit.service" 0644
    install_file "$tmp/update-path" "/etc/systemd/system/$update_unit.path" 0644
    update_env="Environment=HIVE5_RUNNER_UPDATE_DIR=$update_dir"
    say "Hive5: this runner can be updated from the Hive5 app (Settings -> Devices)"
  }
  write_claim_helper() {
    cat <<'HELPER'
#!/bin/sh
# Hive5 host runner claim (written by https://hive5.run/runner.sh --host-secret-stdin, PLQ-590,
# D64 2b). Runs as the service user under hive5-runner.service while the runner is unpaired: it
# presents this host's secret to the Hive5 server and waits until the server's first admin claims
# the host ("Run my agents on this host"). Then it pairs with the one-time pairing token it gets
# once, removes the secret and becomes the runner daemon. The secret is read from a 0600 file and
# reaches curl only in its config on stdin: never in an argv, a log or the journal.
set -eu
bin=/usr/local/bin/hive5-core
state=${HIVE5_CORE_STATE_DIR:?HIVE5_CORE_STATE_DIR is not set}
secret_file=$state/host.secret
conf=$state/host-claim.conf
if [ -s "$state/runner.token" ]; then exec "$bin" daemon --foreground --runner; fi
if ! [ -s "$secret_file" ] || ! [ -s "$conf" ]; then
  echo "hive5-host-claim: this runner is not paired; pair it with runner.sh --server URL" >&2
  exit 2
fi
server=$(sed -n 's/^server=//p' "$conf" | head -n 1)
name=$(sed -n 's/^name=//p' "$conf" | head -n 1 | tr -cd 'A-Za-z0-9._ -')
version=$("$bin" --version 2>/dev/null | awk '{ print $NF; exit }' | tr -cd 'A-Za-z0-9.+-') || version=''
body=$(printf '{"name":"%s","os":"Linux","runnerVersion":"%s"}' "${name:-host}" "$version")
pid=''
trap 'if [ -n "$pid" ]; then kill "$pid" 2>/dev/null; fi; exit 0' TERM INT
nap() {
  sleep "$1" &
  pid=$!
  wait "$pid" || true
  pid=''
}
echo "hive5-host-claim: waiting until the first admin of $server claims this host in Hive5 (\"Run my agents on this host\")"
last=''
interval=10
while :; do
  secret=$(cat "$secret_file")
  out=$(printf 'header = "Authorization: Bearer %s"\n' "$secret" | curl -sS --max-time 20 -K - -X POST -H 'Content-Type: application/json' --data "$body" -w '\n%{http_code}' "$server/api/runners/host/poll" 2>/dev/null) || out='000'
  secret=''
  code=$(printf '%s\n' "$out" | tail -n 1)
  resp=$(printf '%s\n' "$out" | sed '$d')
  case $code in
    200)
      n=$(printf '%s' "$resp" | sed -n 's/.*"intervalSeconds":\([0-9][0-9]*\).*/\1/p')
      if [ -n "$n" ] && [ "$n" -ge 5 ] && [ "$n" -le 60 ]; then interval=$n; fi
      token=$(printf '%s' "$resp" | sed -n 's/.*"pairingToken":"\(hive_rpt_[A-Za-z0-9_-]*\)".*/\1/p')
      if [ -n "$token" ]; then
        echo "hive5-host-claim: claimed in Hive5; pairing with the one-time token"
        st=0
        printf '%s\n' "$token" | "$bin" pair --server "$server" --token-file - || st=$?
        token=''
        if [ "$st" = 0 ] && [ -s "$state/runner.token" ]; then
          rm -f "$secret_file" "$conf"
          echo "hive5-host-claim: paired; starting the runner"
          exec "$bin" daemon --foreground --runner
        fi
        echo "hive5-host-claim: pairing failed (exit $st); waiting for the claim to be made again" >&2
        last=''
      elif [ "$last" != waiting ]; then
        echo "hive5-host-claim: connected to $server; not claimed yet"
        last=waiting
      fi
      ;;
    410)
      rm -f "$secret_file" "$conf"
      echo "hive5-host-claim: this host's runner was removed in Hive5; stopping (uninstall: sh runner.sh --uninstall --purge)" >&2
      exit 4
      ;;
    401)
      if [ "$last" != refused ]; then
        echo "hive5-host-claim: the server does not know this host's secret (HIVE_HOST_RUNNER_SECRET_HASH in its .env); asking again every minute" >&2
        last=refused
      fi
      interval=60
      ;;
    *)
      if [ "$last" != "http-$code" ]; then
        echo "hive5-host-claim: cannot reach $server yet (HTTP $code); trying again" >&2
        last=http-$code
      fi
      ;;
  esac
  nap "$interval"
done
HELPER
  }

  server=''
  token=${HIVE5_PAIRING_TOKEN:-}
  token_src=''
  if [ -n "$token" ]; then token_src='env'; fi
  token_stdin=0
  ts_key=${HIVE5_TAILSCALE_AUTH_KEY:-}
  ts_key_src=''
  if [ -n "$ts_key" ]; then ts_key_src='env'; fi
  ts_key_stdin=0
  host_secret=''
  host_secret_stdin=0
  name=''
  mappings=''
  repair=0
  install_deps=0
  mode=install
  purge=0
  binary=''
  no_start=0
  allow_unsandboxed=0
  if [ "${HIVE5_ALLOW_UNSANDBOXED:-}" = 1 ]; then allow_unsandboxed=1; fi
  svc_user=hive5
  while [ $# -gt 0 ]; do
    case $1 in
      --server) [ $# -ge 2 ] || usage "--server needs a URL"; server=$2; shift 2 ;;
      --server=*) server=${1#*=}; shift ;;
      --token) [ $# -ge 2 ] || usage "--token needs a value"; token=$2; token_src=arg; shift 2 ;;
      --token-file) [ $# -ge 2 ] || usage "--token-file needs a file"; [ -r "$2" ] || fail "cannot read $2"; token=$(head -c 4096 "$2"); token_src='file'; shift 2 ;;
      --token-stdin) token_stdin=1; token_src=stdin; shift ;;
      --tailscale-auth-key) [ $# -ge 2 ] || usage "--tailscale-auth-key needs a value"; ts_key=$2; ts_key_src=arg; shift 2 ;;
      --tailscale-auth-key-file) [ $# -ge 2 ] || usage "--tailscale-auth-key-file needs a file"; [ -r "$2" ] || fail "cannot read $2"; ts_key=$(head -c 4096 "$2"); ts_key_src='file'; shift 2 ;;
      --tailscale-auth-key-stdin) ts_key_stdin=1; ts_key_src=stdin; shift ;;
      --host-secret-stdin) host_secret_stdin=1; shift ;;
      --name) [ $# -ge 2 ] || usage "--name needs a value"; name=$2; shift 2 ;;
      --project | --repo)
        [ $# -ge 2 ] || usage "$1 needs ID=/path"
        case $2 in
          [A-Za-z0-9]*=/*) ;;
          *) usage "$1 expects ID=/absolute/path (got '$2')" ;;
        esac
        mappings="$mappings$1
$2
"
        shift 2
        ;;
      --repair) repair=1; shift ;;
      --install-deps) install_deps=1; shift ;;
      --upgrade) mode=upgrade; shift ;;
      --uninstall) mode=uninstall; shift ;;
      --purge) purge=1; shift ;;
      --binary) [ $# -ge 2 ] || usage "--binary needs a file"; binary=$2; shift 2 ;;
      --no-start) no_start=1; shift ;;
      --allow-unsandboxed) allow_unsandboxed=1; shift ;;
      --user) [ $# -ge 2 ] || usage "--user needs a name"; svc_user=$2; shift 2 ;;
      -h | --help) print_help; exit 0 ;;
      *) usage "unknown option $1" ;;
    esac
  done
  if [ "$host_secret_stdin" = 1 ]; then read_host_secret; fi
  if [ "$token_stdin" = 1 ] || [ "$ts_key_stdin" = 1 ]; then
    stdin_data=$(head -c 8192)
    line=1
    if [ "$token_stdin" = 1 ]; then
      token=$(printf '%s\n' "$stdin_data" | sed -n 1p)
      line=2
    fi
    if [ "$ts_key_stdin" = 1 ]; then ts_key=$(printf '%s\n' "$stdin_data" | sed -n "${line}p"); fi
    stdin_data=''
  fi
  token=$(printf '%s' "$token" | tr -d ' \t\r\n')
  ts_key=$(printf '%s' "$ts_key" | tr -d ' \t\r\n')
  if [ -z "$token" ] && [ "$token_src" = stdin ]; then
    usage "--token-stdin: no token on stdin (with curl | sh, stdin is the script: download runner.sh first, or use HIVE5_PAIRING_TOKEN)"
  fi
  if [ -n "$token" ]; then
    case $token in
      hive_rpt_*) ;;
      *) usage "the pairing token must start with hive_rpt_ (create one in Settings -> Devices)" ;;
    esac
    printf '%s' "$token" | grep -Eq '^hive_rpt_[A-Za-z0-9_-]{16,190}$' || usage "the pairing token has unexpected characters"
  fi
  if [ -z "$ts_key" ] && [ "$ts_key_src" = stdin ]; then
    usage "--tailscale-auth-key-stdin: no auth key on stdin (download runner.sh first, or use HIVE5_TAILSCALE_AUTH_KEY)"
  fi
  if [ -n "$ts_key" ]; then
    if [ "$mode" != install ]; then
      [ "$ts_key_src" = env ] || usage "a Tailscale auth key goes only with an installation (not --upgrade or --uninstall)"
      ts_key=''
    else
      printf '%s' "$ts_key" | grep -Eq '^tskey-auth-[A-Za-z0-9_-]{8,200}$' || usage "the Tailscale auth key must look like tskey-auth-... (create one in the Tailscale admin console or let Hive5 create it)"
    fi
  fi
  if [ "$purge" = 1 ] && [ "$mode" != uninstall ]; then usage "--purge only goes with --uninstall"; fi
  printf '%s' "$svc_user" | grep -Eq '^[a-z_][a-z0-9_-]{0,31}$' || usage "invalid --user"
  if [ -n "$server" ]; then
    case $server in
      https://* | http://*) ;;
      *) usage "--server must start with https:// (or http:// on a private network)" ;;
    esac
    server=${server%/}
    printf '%s' "$server" | grep -Eq '^https?://[A-Za-z0-9.:@_~%-]+(\[[0-9A-Fa-f:.]+\])?(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$' || usage "the server URL has unexpected characters"
  fi
  case $name in
    *[!A-Za-z0-9._\ -]*) usage "--name may contain letters, digits, spaces and . _ -" ;;
  esac

  [ "$(uname -s)" = Linux ] || fail "this installer is for Linux servers (this is $(uname -s))"
  [ "$(id -u)" = 0 ] || fail "run it as root, e.g. curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --server URL"
  case $(uname -m) in
    x86_64 | amd64) triple=x86_64-unknown-linux-musl ;;
    aarch64 | arm64) triple=aarch64-unknown-linux-musl ;;
    *) fail "unsupported CPU architecture $(uname -m) (x86_64 and aarch64 are supported)" ;;
  esac

  home=/var/lib/$svc_user
  state=$home/core
  bin=/usr/local/bin/hive5-core
  unit_name=hive5-runner.service
  unit=/etc/systemd/system/$unit_name
  update_dir=/var/lib/$svc_user-update
  release_file=$update_dir/release
  user_path=$home/.local/bin:$home/.npm-global/bin:/usr/local/bin:/usr/bin:/bin

  have_systemd=0
  if [ "$no_start" = 0 ] && [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then have_systemd=1; fi
  if [ "$no_start" = 0 ] && [ "$have_systemd" = 0 ]; then
    warn "systemd is not running here: the unit is written, but not started (use --no-start to silence this)"
  fi

  as_user() {
    if command -v runuser >/dev/null 2>&1; then
      runuser -u "$svc_user" -- env -i HOME="$home" USER="$svc_user" LOGNAME="$svc_user" PATH="$user_path" HIVE5_CORE_STATE_DIR="$state" LANG=C.UTF-8 "$@"
    else
      # shellcheck disable=SC2016 # expanded by the inner shell
      su -s /bin/sh "$svc_user" -c 'h=$0 u=$1 p=$2 s=$3; shift 3; cd "$h" 2>/dev/null; exec env -i HOME="$h" USER="$u" LOGNAME="$u" PATH="$p" HIVE5_CORE_STATE_DIR="$s" LANG=C.UTF-8 "$@"' \
        "$home" "$svc_user" "$user_path" "$state" "$@"
    fi
  }
  pair_by_code() {
    say "Hive5: pairing with $server without a token: approve this machine in Hive5."
    say "  Open the \"Approve in Hive5\" link below while signed in, check the name and address,"
    say "  and type the code shown here. Waiting up to 10 minutes ..."
    as_user "$bin" pair "$@" </dev/null || fail "pairing failed (not approved in time, or rejected): run the command again"
  }
  systemctl_() { if [ "$have_systemd" = 1 ]; then systemctl "$@"; fi; }

  if [ "$mode" = uninstall ]; then
    if [ "$have_systemd" = 1 ] && [ -f "$unit" ]; then
      say "Hive5: stopping $unit_name (running agent turns get up to 60 s to finish) ..."
      systemctl disable --now "$unit_name" >/dev/null 2>&1 || true
    fi
    systemctl_ disable --now "$update_unit.path" >/dev/null 2>&1 || true
    rm -f "$unit" "/etc/systemd/system/$update_unit.path" "/etc/systemd/system/$update_unit.service"
    systemctl_ daemon-reload || true
    rm -f "$bin" "$bin.previous" "$home/.hive5-runner-release" "$claim_helper" "$update_helper" "$signing_key_file"
    rm -rf "$update_dir"
    rmdir /usr/local/lib/hive5 2>/dev/null || true
    if [ "$purge" = 1 ]; then
      if id "$svc_user" >/dev/null 2>&1; then
        pkill -u "$svc_user" >/dev/null 2>&1 || true
        userdel "$svc_user" >/dev/null 2>&1 || warn "could not remove the user $svc_user"
      fi
      rm -rf "$home"
      say "Hive5: the runner, its state, the pairing and the user $svc_user are removed."
      say "  Remove the device in the app too (Settings -> Devices), or it stays listed as offline."
    else
      say "Hive5: the runner service and binary are removed. Kept: $home (pairing, sessions, checkouts) and the user $svc_user."
      say "  Run again with --uninstall --purge to delete them, or install again to reuse the pairing."
    fi
    exit 0
  fi

  pkg_install() {
    if command -v apt-get >/dev/null 2>&1; then
      DEBIAN_FRONTEND=noninteractive apt-get update -q >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -q "$@" >/dev/null
    elif command -v dnf >/dev/null 2>&1; then
      dnf install -y -q "$@" >/dev/null
    else
      return 1
    fi
  }
  command -v curl >/dev/null 2>&1 || { [ "$install_deps" = 1 ] && pkg_install curl ca-certificates; } || fail "this installer needs curl"
  command -v sha256sum >/dev/null 2>&1 || fail "this installer needs sha256sum (coreutils)"
  command -v useradd >/dev/null 2>&1 || id "$svc_user" >/dev/null 2>&1 || fail "this installer needs useradd (passwd / shadow-utils)"

  missing=''
  for dep in git bwrap; do
    command -v "$dep" >/dev/null 2>&1 || missing="$missing $dep"
  done
  if [ -n "$missing" ] && [ "$install_deps" = 1 ]; then
    pkgs=''
    for dep in $missing; do
      case $dep in
        bwrap) pkgs="$pkgs bubblewrap" ;;
        *) pkgs="$pkgs $dep" ;;
      esac
    done
    say "Hive5: installing$pkgs ..."
    # shellcheck disable=SC2086
    pkg_install $pkgs || warn "could not install$pkgs automatically"
    missing=''
    for dep in git bwrap; do
      command -v "$dep" >/dev/null 2>&1 || missing="$missing $dep"
    done
  fi

  tmp=$(mktemp -d "${TMPDIR:-/tmp}/hive5-runner.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 130' INT TERM

  ts_fail() {
    printf 'hive5: %s\n' "$*" >&2
    exit 5
  }
  tailnet_ip=''
  if [ "$mode" = install ] && [ -n "$ts_key" ]; then
    if ! command -v tailscale >/dev/null 2>&1; then
      [ "$install_deps" = 1 ] || ts_fail "Tailscale is not installed: install it (https://tailscale.com/download/linux) or run again with --install-deps"
      say "Hive5: installing Tailscale (https://tailscale.com/install.sh) ..."
      if curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 15 https://tailscale.com/install.sh -o "$tmp/tailscale-install.sh" \
        && sh "$tmp/tailscale-install.sh" >/dev/null 2>&1; then
        say "Hive5: Tailscale installed"
      else
        warn "the Tailscale installer failed"
      fi
      command -v tailscale >/dev/null 2>&1 || ts_fail "could not install Tailscale automatically (https://tailscale.com/download/linux)"
    fi
    if tailnet_ip=$(tailscale ip -4 2>/dev/null) && [ -n "$tailnet_ip" ]; then
      tailnet_ip=$(printf '%s\n' "$tailnet_ip" | head -n 1)
      say "Hive5: this machine is in a tailnet already ($tailnet_ip); the Tailscale auth key was not used"
    else
      tailnet_ip=''
      say "Hive5: joining the tailnet with the one-time auth key ..."
      (
        umask 077
        printf '%s\n' "$ts_key" >"$tmp/tailscale-auth-key"
      )
      status=0
      tailscale up --auth-key="file:$tmp/tailscale-auth-key" --timeout=90s >/dev/null 2>&1 || status=$?
      rm -f "$tmp/tailscale-auth-key"
      if [ "$status" != 0 ]; then
        ts_fail "could not join the tailnet (tailscale up exit $status): the auth key may be expired or used, or tailscaled is not running (systemctl status tailscaled)"
      fi
      tailnet_ip=$(tailscale ip -4 2>/dev/null | head -n 1) || tailnet_ip=''
      say "Hive5: joined the tailnet${tailnet_ip:+ as $tailnet_ip}"
    fi
  fi
  ts_key=''

  if [ -n "$signing_key" ]; then
    command -v openssl >/dev/null 2>&1 || { [ "$install_deps" = 1 ] && pkg_install openssl; } \
      || fail "this installer needs openssl to check the release signature (apt-get install openssl / dnf install openssl, or --install-deps)"
    mkdir -p "${signing_key_file%/*}"
    write_signing_key >"$tmp/signing-key"
    install_file "$tmp/signing-key" "$signing_key_file" 0644
  fi

  if ! id "$svc_user" >/dev/null 2>&1; then
    say "Hive5: creating the system user $svc_user (home $home) ..."
    useradd --system --user-group --home-dir "$home" --create-home --shell /bin/bash --comment "Hive5 runner" "$svc_user"
  fi
  mkdir -p "$home" "$home/repos" "$state" "$update_dir"
  chmod 0755 "$update_dir"
  rm -f "$home/.hive5-runner-release"
  chown "$svc_user:" "$home" "$home/repos"
  chmod 0750 "$home"
  chown "$svc_user:" "$state"
  chmod 0700 "$state"
  bwrap_ok=0
  if command -v bwrap >/dev/null 2>&1 \
    && as_user bwrap --die-with-parent --unshare-all --share-net --ro-bind / / --dev /dev --proc /proc true >/dev/null 2>&1; then
    bwrap_ok=1
  fi
  if [ ! -e "$state/config.json" ]; then
    sandbox_required=true
    if [ "$bwrap_ok" = 0 ] && [ "$allow_unsandboxed" = 1 ]; then
      sandbox_required=false
      warn "--allow-unsandboxed: agents on this machine can read and change every file of the user $svc_user"
    elif [ "$bwrap_ok" = 0 ] && [ "$no_start" = 0 ]; then
      if command -v bwrap >/dev/null 2>&1; then
        warn "bubblewrap cannot create user namespaces here (Ubuntu 24.04+: check the AppArmor bwrap profile; Debian: sysctl kernel.unprivileged_userns_clone=1)"
      else
        warn "bubblewrap is missing (apt-get install bubblewrap / dnf install bubblewrap, or --install-deps)"
      fi
      fail "no working sandbox for agents, so the runner was not installed. Fix it and run this again, or accept the risk with --allow-unsandboxed (HIVE5_ALLOW_UNSANDBOXED=1)"
    fi
    printf '{\n  "isolation": { "sandbox": "auto", "required": %s }\n}\n' "$sandbox_required" >"$state/config.json"
    chown "$svc_user:" "$state/config.json"
    chmod 0600 "$state/config.json"
  fi

  changed=0
  release=''
  if [ -n "$binary" ]; then
    [ -f "$binary" ] || fail "no such file: $binary"
    cp "$binary" "$tmp/hive5-core"
    release="local-$(sha256sum "$tmp/hive5-core" | cut -c1-12)"
  else
    proto='=https'
    case $base_url in
      https://*) ;;
      http://*) proto='=http,https' ;;
      *) fail "HIVE5_BASE_URL must start with https:// (or http:// for a local mirror)" ;;
    esac
    fetch() { curl -fsSL --proto "$proto" --proto-redir "$proto" --retry 3 --connect-timeout 15 "$@"; }
    release=$(fetch "$base_url/download/core/LATEST") || fail "could not read $base_url/download/core/LATEST"
    release=$(printf '%s' "$release" | tr -d '\r\n')
    if ! printf '%s\n' "$release" | grep -Eqx '[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z][0-9A-Za-z.]{0,39})?' \
      || printf '%s' "$release" | grep -q '\.\.'; then
      fail "unexpected release name in core/LATEST: '$release'"
    fi
  fi

  installed=''
  if [ -f "$release_file" ]; then installed=$(head -n 1 "$release_file" | tr -d '\r\n'); fi
  if [ -x "$bin" ] && [ "$installed" = "$release" ]; then
    say "Hive5: hive5-core $release is installed already"
  else
    if [ -z "$binary" ]; then
      file=hive5-core-$triple
      say "Hive5: downloading hive5-core $release ($triple) ..."
      fetch -o "$tmp/hive5-core" "$base_url/download/core/$release/$file" || fail "download failed: $base_url/download/core/$release/$file"
      fetch -o "$tmp/SHA256SUMS" "$base_url/download/core/$release/SHA256SUMS" || fail "download failed: core/$release/SHA256SUMS"
      expected=$(grep -E "^[0-9a-f]{64}  \\*?$file\$" "$tmp/SHA256SUMS" | head -n 1 | cut -c1-64) || true
      [ -n "$expected" ] || fail "SHA256SUMS has no entry for $file"
      actual=$(sha256sum "$tmp/hive5-core" | cut -c1-64)
      [ "$actual" = "$expected" ] || fail "checksum mismatch for $file; nothing was installed"
      say "Hive5: checksum OK"
      if [ -n "$signing_key" ]; then
        fetch -o "$tmp/SHA256SUMS.sig" "$base_url/download/core/$release/SHA256SUMS.sig" || fail "download failed: core/$release/SHA256SUMS.sig"
        openssl dgst -sha256 -verify "$signing_key_file" -signature "$tmp/SHA256SUMS.sig" "$tmp/SHA256SUMS" >/dev/null 2>&1 \
          || fail "the signature of $release is not valid; nothing was installed"
        say "Hive5: signature OK"
      fi
    fi
    chmod 0755 "$tmp/hive5-core"
    "$tmp/hive5-core" --version >/dev/null 2>&1 || fail "the downloaded hive5-core does not run on this machine"
    cp "$tmp/hive5-core" "$bin.new"
    chmod 0755 "$bin.new"
    mv -f "$bin.new" "$bin"
    printf '%s\n' "$release" >"$release_file"
    changed=1
    say "Hive5: installed $("$bin" --version) at $bin"
  fi

  paired=0
  if [ -s "$state/runner.token" ] && [ -f "$state/runner.json" ]; then paired=1; fi
  paired_server=''
  if [ "$paired" = 1 ]; then
    paired_server=$(sed -n 's/^ *"server": *"\([^"]*\)".*/\1/p' "$state/runner.json" | head -n 1)
  fi

  if [ "$mode" = install ]; then
    if [ -z "$server" ]; then
      [ "$paired" = 1 ] || usage "--server is required for the first installation"
      server=$paired_server
    fi
    if [ "$paired" = 1 ] && [ "$repair" = 0 ] && [ "$paired_server" = "$server" ]; then
      say "Hive5: already paired with $server (use --repair to pair again)"
      if [ -n "$token" ]; then say "  The pairing token was not used; it expires on its own."; fi
    elif [ -n "$host_secret" ] && [ "$paired" = 0 ]; then
      say "Hive5: not pairing now: the server's first admin claims this host in Hive5 (PLQ-590)"
    else
      if [ "$paired" = 1 ] && [ "$paired_server" != "$server" ]; then say "Hive5: paired with $paired_server so far; pairing with $server"; fi
      set -- --server "$server"
      if [ -n "$name" ]; then set -- "$@" --name "$name"; fi
      if [ -n "$token" ]; then
        say "Hive5: pairing with $server using the one-time token ..."
        status=0
        printf '%s\n' "$token" | as_user "$bin" pair "$@" --token-file - || status=$?
        if [ "$status" = 4 ]; then
          printf 'hive5: the server rejected the pairing token (invalid, expired or already used); create a new one in Settings -> Devices\n' >&2
          exit 4
        fi
        [ "$status" = 0 ] || fail "pairing failed (exit $status)"
      else
        pair_by_code "$@"
      fi
      changed=1
    fi
    token=''

    if [ -n "$mappings" ]; then
      set --
      flag=''
      while IFS= read -r line; do
        if [ -z "$flag" ]; then
          flag=$line
          continue
        fi
        path=${line#*=}
        [ -d "$path" ] || fail "$flag $line: $path is not a directory"
        as_user test -r "$path" -a -w "$path" -a -x "$path" \
          || warn "$path is not readable and writable for the user $svc_user (chown -R $svc_user: '$path' or add the user to its group)"
        set -- "$@" "$flag" "$line"
        flag=''
      done <<EOF
$mappings
EOF
      before=$(cksum <"$state/runner.json")
      as_user "$bin" runner --no-start "$@" || fail "could not store the project mappings"
      if [ "$(cksum <"$state/runner.json")" != "$before" ]; then
        say "Hive5: project mappings stored"
        changed=1
      else
        say "Hive5: project mappings unchanged"
      fi
    fi
  else
    [ "$paired" = 1 ] || warn "this machine is not paired yet: run it again with --server URL"
  fi

  exec_start="$bin daemon --foreground --runner"
  if [ "$mode" = install ] && [ -n "$host_secret" ]; then store_host_secret; fi
  host_secret=''
  host_claim_files
  if [ "$host_claim" = 1 ]; then exec_start=$claim_helper; fi

  install_update_helper

  cat >"$tmp/unit" <<EOF
# Hive5 runner: hive5-core as a headless device runner (written by https://hive5.run/runner.sh,
# PLQ-506; docs/HIVE5-CORE.md §2.5, §10). Re-running runner.sh rewrites this file; put changes
# in a drop-in (systemctl edit $unit_name).
[Unit]
Description=Hive5 runner (hive5-core)
Documentation=https://github.com/mateuszpalak/hive5/blob/main/docs/HIVE5-CORE.md
After=network-online.target
Wants=network-online.target
# at most 10 starts in 5 minutes (Restart= below)
StartLimitIntervalSec=300
StartLimitBurst=10

[Service]
Type=simple
User=$svc_user
Group=$svc_user
WorkingDirectory=$home
Environment=HOME=$home
Environment=HIVE5_CORE_STATE_DIR=$state
# the user's own tools: claude (Claude Code CLI), git, gh; the daemon resolves claude on this PATH
Environment=PATH=$user_path
ExecStart=$exec_start
# drain: running agent turns get up to 60 s, then the daemon exits on its own
ExecStop=/bin/sh -c '"$bin" server stop --drain --timeout 60 || exit 0; i=0; while [ "\$i" -lt 75 ] && kill -0 "\$MAINPID" 2>/dev/null; do sleep 1; i=\$((i+1)); done'
TimeoutStopSec=90
KillMode=mixed
Restart=on-failure
RestartSec=5s
# 2 = usage, 3 = another instance owns the state dir, 4 = device token rejected (pair again)
RestartPreventExitStatus=2 3 4
LimitNOFILE=65536
UMask=0027
# per-session CPU, memory and pids limits (cgroup v2, docs/HIVE5-CORE.md §9.5): the daemon gets
# its own cgroup subtree and puts every session into a child of it
Delegate=yes
Environment=HIVE5_CORE_CGROUP=delegated
$update_env

# Hardening that keeps bubblewrap (the per-session sandbox, unprivileged user namespaces)
# working. Not set on purpose: ProtectKernelTunables / ProtectKernelLogs / ProtectProc (they
# over-mount /proc, and bwrap in a user namespace cannot mount a fresh /proc then),
# PrivateUsers / RestrictNamespaces / SystemCallFilter (bwrap needs user namespaces),
# ProtectHome (projects may live in /home), ProtectControlGroups (it makes the delegated cgroup
# subtree read-only). NoNewPrivileges rules out a setuid bwrap, which current Debian, Ubuntu and
# Fedora do not use.
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=full
PrivateTmp=yes
ProtectKernelModules=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK

[Install]
WantedBy=multi-user.target
EOF
  if ! [ -f "$unit" ] || ! cmp -s "$tmp/unit" "$unit"; then
    cp "$tmp/unit" "$unit"
    chmod 0644 "$unit"
    say "Hive5: wrote $unit"
    changed=1
  fi

  claude_ok=0
  if as_user sh -c 'command -v claude' >/dev/null 2>&1; then claude_ok=1; fi
  if [ "$claude_ok" = 0 ] && [ "$install_deps" = 1 ]; then
    say "Hive5: installing the Claude Code CLI for $svc_user (https://claude.ai/install.sh) ..."
    if as_user sh -c 'curl -fsSL --proto =https --proto-redir =https https://claude.ai/install.sh | bash' >/dev/null 2>&1 && as_user sh -c 'command -v claude' >/dev/null 2>&1; then
      claude_ok=1
    else
      warn "could not install the Claude Code CLI automatically"
    fi
  fi

  if [ "$have_systemd" = 1 ]; then
    systemctl daemon-reload
    systemctl enable "$unit_name" >/dev/null 2>&1
    if [ -n "$update_env" ]; then systemctl enable --now "$update_unit.path" >/dev/null 2>&1 || warn "could not start $update_unit.path"; fi
    if [ -s "$state/runner.token" ] || [ "$host_claim" = 1 ]; then
      if [ "$changed" = 1 ] || ! systemctl is-active --quiet "$unit_name"; then
        say "Hive5: (re)starting $unit_name ..."
        systemctl restart "$unit_name"
        sleep 2
      else
        say "Hive5: nothing changed; $unit_name keeps running"
      fi
      systemctl --no-pager --lines=5 status "$unit_name" || true
    fi
  elif [ "$no_start" = 1 ]; then
    say "Hive5: --no-start: not starting the service (start it with: systemctl enable --now $unit_name)"
  fi

  say ""
  if [ -s "$state/runner.token" ]; then
    say "Hive5 runner is installed and paired."
  elif [ "$host_claim" = 1 ]; then
    say "Hive5 runner is installed on this server's host and waits to be claimed: the server's first admin"
    say "  opens Hive5 and clicks \"Run my agents on this host\" (Dashboard, or Settings -> Devices). Until then it"
    say "  has no device and gets no runs. The host secret is in $state/host.secret (only $svc_user can read it)."
  else
    say "Hive5 runner is installed but not paired: run again with --server URL [--token-stdin]."
  fi
  if [ -n "$tailnet_ip" ]; then say "  Tailnet: $tailnet_ip (tailscale status)"; fi
  say "  Status:  systemctl status $unit_name    Logs: journalctl -u $unit_name -f"
  say "  State:   $state (user $svc_user)    Checkouts: $home/repos"
  if [ "$claude_ok" = 0 ]; then
    say "  Missing: the Claude Code CLI for $svc_user. Install it and log in once:"
    say "           sudo -iu $svc_user sh -c 'curl -fsSL https://claude.ai/install.sh | bash'"
    say "           sudo -iu $svc_user claude      (then /login, and /exit)"
  else
    say "  Claude:  make sure $svc_user is logged in once: sudo -iu $svc_user claude  (then /login)"
  fi
  case " $missing " in
    *" git "*) say "  Missing: git (apt-get install git / dnf install git), or run again with --install-deps" ;;
  esac
  if [ "$bwrap_ok" = 0 ]; then
    no_sandbox="agent runs are refused until it works"
    if grep -Eq '"required": *false|"sandbox": *"none"' "$state/config.json"; then no_sandbox="agents run without a sandbox, as $state/config.json allows"; fi
    if command -v bwrap >/dev/null 2>&1; then
      say "  Sandbox: bubblewrap cannot create user namespaces here; $no_sandbox."
      say "           Ubuntu 24.04+: check the AppArmor bwrap profile; Debian: sysctl kernel.unprivileged_userns_clone=1"
    else
      say "  Sandbox: bubblewrap is missing (apt-get install bubblewrap / dnf install bubblewrap, or --install-deps);"
      say "           $no_sandbox (after installing it, restart the service)"
    fi
  fi
  say "  Projects: clone repositories into $home/repos as $svc_user and map them with"
  say "           --project ID=/path (run this script again), or in the Hive5 app"
}

main "$@"
