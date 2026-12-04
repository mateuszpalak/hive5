#!/usr/bin/env bash
# End-to-end test of the setup without copying secrets (D64, PLQ-581, post-merge check PLQ-591) in
# throwaway containers: server.sh on a fresh "host" (Debian with systemd and Docker) installs the
# server and the unpaired host runner; the first admin is created with the token that
# `server.sh --print-setup-token` reads (what the desktop app runs over SSH); the admin claims the
# host runner with one click and it is online as their own device; the admin signs that device in
# to Claude from Hive5 (provider.login.*, a stand-in Claude CLI); a second machine runs runner.sh
# without any token, prints a code, and the admin approves it as their own machine (ownMachine,
# useAsMyDevice) through the API.
#
#   packaging/core/test-setup-no-secrets.sh <core dist dir> <server image>
#
# <core dist dir> is what packaging/core/release.sh wrote (LATEST + <release>/ with the musl
# binaries); <server image> a hive5-server image built from this checkout
# (docker build -f apps/server/Dockerfile -t hive5-server-e2e .). Nothing on this machine is
# touched except the containers, the image and the network this script creates.
#
# Fakes: the Claude Code CLI is a stand-in (crates/hive5-core/tests/fake_claude.py behind a small
# wrapper that keeps its fake credentials in the service user's home), the download mirror stands
# in for https://hive5.run, and the API calls stand in for the clicks in the web UI.
#
# Environment: DOCKER (docker command, default docker)
# shellcheck disable=SC2015 # `A && ok || die` pairs
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
dist=${1:?usage: test-setup-no-secrets.sh <core dist dir> <server image>}
dist=$(cd "$dist" && pwd)
image=${2:?usage: test-setup-no-secrets.sh <core dist dir> <server image>}
docker=${DOCKER:-docker}

work=$(mktemp -d "${TMPDIR:-/tmp}/hive5-d64-e2e.XXXXXX")
net=hive5-d64-e2e-$$
host=hive5-d64-host-$$
dev2=hive5-d64-dev2-$$
mirror=hive5-d64-mirror-$$
cleanup() {
  $docker rm -f -v "$host" "$dev2" "$mirror" >/dev/null 2>&1 || true
  $docker network rm "$net" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

pass=0
ok() { pass=$((pass + 1)); echo "  ok - $*"; }
die() { echo "  FAIL - $*" >&2; exit 1; }
step() { echo; echo "== $*"; }

# --- mirror: compose.yml, runner.sh and download/core/ as https://hive5.run serves them ----------
mkdir -p "$work/mirror/download"
cp "$repo/apps/landing/public/compose.yml" "$repo/apps/landing/public/runner.sh" "$work/mirror/"
cp -R "$dist" "$work/mirror/download/core"
chmod -R a+rX "$work"
$docker network create "$net" >/dev/null
$docker run -d --name "$mirror" --network "$net" -v "$work/mirror:/srv:ro" python:3-alpine python3 -m http.server 8000 --directory /srv >/dev/null

# --- the machines: Debian 13 with systemd (the host also with Docker) ------------------------------
step "images"
cp "$repo/crates/hive5-core/tests/fake_claude.py" "$work/fake_claude.py"
cat >"$work/claude" <<'EOF'
#!/bin/sh
# stand-in Claude Code CLI: fake_claude.py with its credentials in the calling user's home
st="${HOME:-/tmp}/.fake-claude"
case "$1" in
  --version | -v) echo "2.0.0 (Claude Code)"; exit 0 ;;
esac
if [ "$1 ${2:-}" = "auth status" ] && [ ! -f "$st/credentials.json" ]; then
  echo '{"loggedIn": false}'
  exit 0
fi
FAKE_CLAUDE_STATE=$st exec python3 /usr/local/lib/fake_claude.py "$@"
EOF
cat >"$work/Dockerfile.host" <<'EOF'
FROM debian:trixie
RUN apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends \
      systemd systemd-sysv dbus curl ca-certificates git bubblewrap procps python3 docker.io docker-cli docker-compose >/dev/null \
    && rm -rf /var/lib/apt/lists/* \
    && systemctl mask systemd-logind.service getty.target console-getty.service
COPY fake_claude.py /usr/local/lib/fake_claude.py
COPY claude /usr/local/bin/claude
RUN chmod 644 /usr/local/lib/fake_claude.py && chmod 755 /usr/local/bin/claude
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
EOF
$docker build -q -t hive5-d64-e2e -f "$work/Dockerfile.host" "$work" >/dev/null
ok "debian:trixie with systemd, Docker and a stand-in Claude CLI"

for c in "$host" "$dev2"; do
  $docker run -d --name "$c" --hostname "$c" --privileged --cgroupns=host --tmpfs /run --tmpfs /run/lock -v /var/lib/docker \
    --network "$net" -v "$repo/apps/landing/public/server.sh:/server.sh:ro" -v "$repo/apps/landing/public/runner.sh:/runner.sh:ro" hive5-d64-e2e >/dev/null
done
in_h() { $docker exec -i "$host" "$@"; }
in_2() { $docker exec -i "$dev2" "$@"; }
for _ in $(seq 1 90); do
  in_h docker info >/dev/null 2>&1 && break
  sleep 1
done
in_h docker info >/dev/null 2>&1 || die "the host's Docker daemon did not start"
$docker save pgvector/pgvector:pg17 | in_h docker load -q >/dev/null
$docker save "$image" | in_h docker load -q >/dev/null
in_h docker tag "$image" ghcr.io/mateuszpalak/hive5-server:e2e
ok "server image $image and pgvector loaded into the host's Docker"

# api <method> <path> [bearer] [json body on stdin]: prints "<status> <body>" (from inside the host)
cat >"$work/api.py" <<'EOF'
import sys, urllib.request, urllib.error
method, path = sys.argv[1], sys.argv[2]
token = sys.argv[3] if len(sys.argv) > 3 else ''
data = sys.stdin.read().encode() if method != 'GET' else None
req = urllib.request.Request('http://127.0.0.1:3000' + path, data=data, method=method)
req.add_header('content-type', 'application/json')
if token:
    req.add_header('authorization', 'Bearer ' + token)
try:
    with urllib.request.urlopen(req, timeout=20) as r:
        print(r.status, r.read().decode())
except urllib.error.HTTPError as e:
    print(e.code, e.read().decode())
EOF
$docker cp "$work/api.py" "$host:/api.py" >/dev/null
api() { in_h python3 /api.py "$@"; }
field() { # <a.b.c>: one value of the JSON body of "<status> <body>"
  python3 -c $'import json,sys\nv=json.loads(sys.stdin.read().split(" ",1)[1])\nfor k in sys.argv[1].split("."):\n    v=v[int(k)] if k.isdigit() else v[k]\nprint(str(v).lower() if isinstance(v,bool) else v)' "$1"
}
status() { cut -d' ' -f1; }
psql_h() { in_h sh -c "cd /opt/hive5 && docker compose exec -T hive-postgres psql -U hive -d hive -Atc \"$1\""; }
# the online devices: "<id> <ownerId> <myDevice> <providerLogin> <name>" per line
online_devices() {
  api GET /api/runners/devices "$admin" | python3 -c 'import json,sys
for d in json.loads(sys.stdin.read().split(" ",1)[1])["devices"]:
    if d["online"]: print(d["id"], d["ownerId"], d.get("myDevice"), d.get("providerLogin"), d["name"])'
}

# --- 1. server.sh on a fresh host (also reachable from the second machine) ------------------------
step "server.sh: fresh install, host runner unpaired"
out=$(in_h env HIVE5_BASE_URL="http://$mirror:8000" sh /server.sh --tag e2e --no-pull --timeout 300 --bind 0.0.0.0 2>&1) || { echo "$out"; die "server.sh failed"; }
echo "$out" | sed -e 's/hive_setup_[A-Za-z0-9_-]*/hive_setup_<redacted>/g' -e 's/^/    | /'
grep -q 'hive_host_' <<<"$out" && die "the host secret was printed" || ok "host secret never printed"
grep -q 'host runner:  installed, waiting for the first admin' <<<"$out" && ok "summary names the waiting host runner" || die "no host runner line"
grep -q 'setup link:   http://<this-server-address>:3000/#setup=hive_setup_' <<<"$out" && grep -q 'desktop app:  hive5://setup?server=' <<<"$out" && ok "setup links printed (browser and desktop app)" || die "no setup links"
grep -q 'Run my agents on this host' <<<"$out" && ok "next steps name the claim" || die "next steps do not name the claim"
help=$(in_h sh /server.sh --help)
for o in --install-docker --print-setup-token --host-runner --no-host-runner --compose-file; do
  grep -q -- "$o" <<<"$help" || die "--help does not list $o"
done
ok "--help lists --install-docker, --print-setup-token, --host-runner, --no-host-runner, --compose-file"
for _ in $(seq 1 30); do grep -q 'not claimed yet' <<<"$(in_h journalctl -u hive5-runner --no-pager)" && break; sleep 1; done
grep -q 'not claimed yet' <<<"$(in_h journalctl -u hive5-runner --no-pager)" && ok "host runner connected, not claimed yet" || { in_h journalctl -u hive5-runner --no-pager | tail -20; die "the claim helper did not reach the server"; }

# --- 2. first admin with the token server.sh --print-setup-token reads ----------------------------
step "first admin: the token read by server.sh --print-setup-token (as the desktop app does over SSH)"
setup=$(in_h sh /server.sh --print-setup-token)
[[ "$setup" =~ ^hive_setup_[A-Za-z0-9_-]{22,189}$ ]] && ok "--print-setup-token printed one token and nothing else" || die "--print-setup-token output is not one token"
[[ "$setup" == "$(in_h sed -n 's/^HIVE_SETUP_TOKEN=//p' /opt/hive5/.env)" ]] && ok "it is the install's HIVE_SETUP_TOKEN" || die "a different token"
r=$(printf '{"token":"%s","email":"owner@example.com","name":"Owner","password":"correct horse battery staple"}' "$setup" | api POST /api/setup/admin)
[[ "$(status <<<"$r")" == 200 ]] || die "setup/admin: $(status <<<"$r")"
admin=$(field token <<<"$r")
admin_id=$(field user.id <<<"$r")
ok "first admin created with it"
set +e
in_h sh /server.sh --print-setup-token >/dev/null 2>&1
st=$?
set -e
[[ $st == 4 ]] && ok "--print-setup-token afterwards: exit 4 (the first admin exists)" || die "--print-setup-token after setup: exit $st"
unset setup

# --- 3. claim the host runner ------------------------------------------------------------------------
step "claim: the host runner becomes the admin's own device"
r=$(api GET /api/runners/host "$admin")
[[ "$(field state <<<"$r")" == unclaimed && "$(field canClaim <<<"$r")" == true ]] && ok "GET /host: unclaimed, canClaim" || die "host: $r"
r=$(api POST /api/runners/host/claim "$admin" <<<'{}')
[[ "$(status <<<"$r")" == 200 ]] && ok "claimed" || die "claim: $r"
hostdev=''
for _ in $(seq 1 40); do
  hostdev=$(online_devices | head -n 1)
  [[ -n "$hostdev" ]] && break
  sleep 1
done
[[ -n "$hostdev" ]] || { in_h journalctl -u hive5-runner --no-pager | tail -20; die "no device online after the claim"; }
read -r host_id owner my plogin _ <<<"$hostdev"
[[ "$owner" == "$admin_id" && "$my" == True ]] && ok "the host is online as the admin's own device (myDevice)" || die "device: $hostdev"
[[ "$plogin" == True ]] && ok "hive5-core 0.4.0 on the host: providerLogin offered" || die "providerLogin $plogin"

# --- 4. Claude login on the host runner, started from Hive5 ----------------------------------------
step "provider login on the host runner through Hive5 (stand-in Claude CLI)"
r=$(api POST "/api/runners/devices/$host_id/provider-login" "$admin" <<<'{"provider":"claude"}')
[[ "$(status <<<"$r")" == 200 ]] || { in_h journalctl -u hive5-runner --no-pager | tail -20; die "provider-login start: $r"; }
login_id=$(field loginId <<<"$r")
login_url=$(field url <<<"$r")
[[ "$login_url" == https://claude.ai/oauth/authorize* ]] && ok "the device sent its sign-in URL (claude.ai)" || die "url $login_url"
r=$(api POST "/api/runners/devices/$host_id/provider-login/$login_id/complete" "$admin" <<<'{"code":"bad-code#state"}')
[[ "$(status <<<"$r")" == 400 ]] && ok "a wrong code is refused (400)" || die "bad code: $r"
r=$(api POST "/api/runners/devices/$host_id/provider-login" "$admin" <<<'{"provider":"claude"}')
login_id=$(field loginId <<<"$r")
r=$(api POST "/api/runners/devices/$host_id/provider-login/$login_id/complete" "$admin" <<<'{"code":"good-code#state"}')
[[ "$(status <<<"$r")" == 200 ]] && ok "the code from claude.ai completes the login" || die "complete: $r"
in_h test -f /var/lib/hive5/.fake-claude/credentials.json && [[ "$(in_h stat -c %U /var/lib/hive5/.fake-claude/credentials.json)" == hive5 ]] && ok "credentials stay on the device, owned by hive5" || die "no credentials on the device ($(in_h sh -c 'ls -la /var/lib/hive5 2>&1' | tr '\n' ' '))"
logged=''
for _ in $(seq 1 20); do
  logged=$(psql_h "SELECT provider_logins->'claude'->>'loggedIn' FROM runner_devices WHERE id = '$host_id'")
  [[ "$logged" == true ]] && break
  sleep 1
done
[[ "$logged" == true ]] && ok "the device reported the login (device.providers: loggedIn)" || die "login not reported ($logged)"
grep -q 'FAKE-SECRET\|good-code' <<<"$(in_h sh -c 'journalctl --no-pager; cd /opt/hive5 && docker compose logs hive-server 2>&1')" && die "the code or credentials are in a log" || ok "neither the code nor the credentials in the journal or the server log"

# --- 5. a second machine, paired with no secret ----------------------------------------------------
step "second device: runner.sh without a token, approved by code as the admin's own machine"
in_2 sh -c "HIVE5_BASE_URL=http://$mirror:8000 sh /runner.sh --server http://$host:3000 --name second-box >/pair.log 2>&1; echo \$? >/pair.exit" &
pair_pid=$!
code=''
for _ in $(seq 1 90); do
  code=$(in_2 sh -c 'sed -n "s/.*type this code: \([A-Z0-9]\{4\}-[A-Z0-9]\{4\}\).*/\1/p" /pair.log 2>/dev/null' | head -n 1)
  [[ -n "$code" ]] && break
  sleep 1
done
[[ -n "$code" ]] || { in_2 cat /pair.log; die "runner.sh printed no code"; }
in_2 cat /pair.log | sed 's/^/    | /'
grep -q 'Approve in Hive5' <<<"$(in_2 cat /pair.log)" && ok "runner.sh printed \"Approve in Hive5\" and a code" || die "no Approve line"
grep -q 'hive_rpt_' <<<"$(in_2 cat /pair.log)" && die "a pairing token in the output" || ok "no secret anywhere in the command or its output"
r=$(api GET "/api/runners/pairings/$code" "$admin")
[[ "$(field pairing.name <<<"$r")" == second-box ]] && ok "the approve screen sees name second-box, os $(field pairing.os <<<"$r"), from $(field pairing.requesterIp <<<"$r")" || die "pairing view: $r"
r=$(api POST /api/runners/pairings/approve "$admin" <<<"{\"userCode\":\"$code\",\"useAsMyDevice\":true}")
[[ "$(status <<<"$r")" == 200 && "$(field device.myDevice <<<"$r")" == true && "$(field device.ownerId <<<"$r")" == "$admin_id" ]] && ok "approved with ownMachine (useAsMyDevice): the admin's own device" || die "approve: $r"
dev2_id=$(field device.id <<<"$r")
wait "$pair_pid" || true
[[ "$(in_2 cat /pair.exit)" == 0 ]] && ok "runner.sh finished after the approval (exit 0)" || { in_2 cat /pair.log; die "runner.sh exit $(in_2 cat /pair.exit)"; }
for _ in $(seq 1 40); do
  online_devices | grep -q "^$dev2_id " && break
  sleep 1
done
online_devices | grep -q "^$dev2_id $admin_id True" && ok "second device online as the admin's own" || die "second device not online: $(online_devices)"
[[ "$(online_devices | wc -l)" == 2 ]] && ok "two devices online: the host and the second machine" || die "devices: $(online_devices)"
audit=$(psql_h "SELECT action FROM audit_log WHERE action IN ('runner.host.claimed','runner.device.paired','runner.device.provider_login.started','runner.device.provider_login.completed','runner.device.provider_login.failed') ORDER BY created_at")
ok "audit trail: $(tr '\n' ' ' <<<"$audit")"
grep -q 'hive_host_\|hive_rpt_\|hive_setup_' <<<"$(in_h journalctl --no-pager; in_2 journalctl --no-pager)" && die "a secret is in a journal" || ok "no host secret, pairing token or setup token in either journal"

echo
echo "setup without secrets e2e: $pass checks passed"
