#!/usr/bin/env bash
# End-to-end test of PLQ-590 (D64 2b) in a throwaway container: apps/landing/public/server.sh on a
# fresh "host" (Debian with systemd and Docker) sets up the Hive5 server and, next to it, the host
# runner unpaired with a host secret; the first admin claims it with one click and it becomes their
# own device. Then: the secret is gone, a restart keeps the pairing, and a host runner set up again
# with --host-runner is removed in Hive5 and stops.
#
#   packaging/core/test-server-host-runner.sh <core dist dir> <server image>
#
# <core dist dir> is what packaging/core/release.sh wrote (LATEST + <release>/ with the musl
# binaries); <server image> a hive5-server image built from this checkout
# (docker build -f apps/server/Dockerfile -t hive5-server-e2e .). Everything runs inside one
# privileged container with its own Docker daemon and a download mirror container on a private
# docker network; nothing on this machine is touched except those containers and the network.
#
# Environment: DOCKER (docker command, default docker)
# shellcheck disable=SC2015,SC2001 # `A && ok || die` pairs; indented output
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
dist=${1:?usage: test-server-host-runner.sh <core dist dir> <server image>}
dist=$(cd "$dist" && pwd)
image=${2:?usage: test-server-host-runner.sh <core dist dir> <server image>}
docker=${DOCKER:-docker}

work=$(mktemp -d "${TMPDIR:-/tmp}/hive5-host-e2e.XXXXXX")
net=hive5-host-e2e-$$
host=hive5-host-e2e-$$
mirror=hive5-host-e2e-mirror-$$
cleanup() {
  $docker rm -f -v "$host" "$mirror" >/dev/null 2>&1 || true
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

# --- the host: Debian 13 with systemd and Docker -----------------------------------------------
step "host image"
cat >"$work/Dockerfile.host" <<'EOF'
FROM debian:trixie
RUN apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends \
      systemd systemd-sysv dbus curl ca-certificates git bubblewrap procps python3 docker.io docker-cli docker-compose >/dev/null \
    && rm -rf /var/lib/apt/lists/* \
    && systemctl mask systemd-logind.service getty.target console-getty.service
# a stand-in Claude Code CLI (the real one needs a login); hive5-core only resolves it here
RUN printf '#!/bin/sh\necho "2.0.0 (Claude Code)"\n' >/usr/local/bin/claude && chmod 755 /usr/local/bin/claude
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
EOF
$docker build -q -t hive5-host-e2e -f "$work/Dockerfile.host" "$work" >/dev/null
ok "debian:trixie with systemd, docker.io, docker-cli and docker-compose"

$docker run -d --name "$host" --privileged --cgroupns=host --tmpfs /run --tmpfs /run/lock -v /var/lib/docker \
  --network "$net" -v "$repo/apps/landing/public/server.sh:/server.sh:ro" -v "$repo/apps/landing/public/runner.sh:/runner.sh:ro" hive5-host-e2e >/dev/null
in_h() { $docker exec -i "$host" "$@"; }
for _ in $(seq 1 90); do
  in_h docker info >/dev/null 2>&1 && break
  sleep 1
done
in_h docker info >/dev/null 2>&1 || die "the host's Docker daemon did not start"
$docker save pgvector/pgvector:pg17 | in_h docker load -q >/dev/null
$docker save "$image" | in_h docker load -q >/dev/null
in_h docker tag "$image" ghcr.io/mateuszpalak/hive5-server:e2e
ok "server image $image and pgvector loaded into the host's Docker"

# --- HTTP from inside the host (the server listens on its 127.0.0.1:3000) -------------------------
# api <method> <path> [bearer] [json body on stdin]: prints "<status> <body>"
cat >"$work/api.py" <<'EOF'
import json, sys, urllib.request, urllib.error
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

# --- 1. server.sh on a fresh host -----------------------------------------------------------------
step "server.sh on a fresh host: server + host runner, unpaired"
out=$(in_h env HIVE5_BASE_URL="http://$mirror:8000" sh /server.sh --tag e2e --no-pull --timeout 300 2>&1) || { echo "$out"; die "server.sh failed"; }
echo "$out" | sed 's/^/    | /'
grep -q 'hive_host_' <<<"$out" && die "the host secret was printed" || ok "host secret never printed"
grep -q 'host runner:  installed, waiting for the first admin' <<<"$out" && ok "summary names the waiting host runner" || die "no host runner line in the summary"
hash=$(in_h sed -n 's/^HIVE_HOST_RUNNER_SECRET_HASH=//p' /opt/hive5/.env)
[[ "$hash" =~ ^[0-9a-f]{64}$ ]] && ok ".env has the SHA-256 of the host secret" || die ".env has no hash ($hash)"
in_h grep -q 'hive_host_' /opt/hive5/.env && die ".env holds the secret" || ok ".env does not hold the secret"
[[ "$(in_h stat -c '%U %a' /var/lib/hive5/core/host.secret)" == "hive5 600" ]] && ok "host.secret: hive5, 0600" || die "host.secret mode $(in_h stat -c '%U %a' /var/lib/hive5/core/host.secret)"
[[ "$(in_h sh -c 'tr -d "\n" </var/lib/hive5/core/host.secret | sha256sum | cut -c1-64')" == "$hash" ]] && ok "the stored secret matches the server's hash" || die "hash mismatch"
in_h test ! -e /var/lib/hive5/core/runner.token && ok "not paired: no device token" || die "already paired"
unit=$(in_h systemctl cat hive5-runner)
grep -qxF 'ExecStart=/usr/local/lib/hive5/hive5-host-claim' <<<"$unit" && grep -qxF 'User=hive5' <<<"$unit" && ok "unit runs the claim helper as hive5" || die "unit: $(grep -E '^(ExecStart|User)=' <<<"$unit")"
in_h systemctl is-active --quiet hive5-runner && ok "hive5-runner.service active" || die "hive5-runner.service not active"
[[ "$(in_h ps -o user= -p "$(in_h systemctl show -p MainPID --value hive5-runner)")" == hive5 ]] && ok "claim helper runs as hive5" || die "claim helper not as hive5"
grep -q 'hive_host_' <<<"$(in_h ps -eo args)" && die "the secret is in a process's arguments" || ok "secret in no process's arguments"
for _ in $(seq 1 30); do grep -q 'not claimed yet' <<<"$(in_h journalctl -u hive5-runner --no-pager)" && break; sleep 1; done
grep -q 'not claimed yet' <<<"$(in_h journalctl -u hive5-runner --no-pager)" && ok "journal: connected, not claimed yet" || { in_h journalctl -u hive5-runner --no-pager | tail -20; die "the helper did not reach the server"; }
grep -q 'hive_host_' <<<"$(in_h journalctl --no-pager)" && die "the secret is in the journal" || ok "secret not in the journal"
grep -q 'hive_host_' <<<"$(in_h sh -c 'docker logs hive5-hive-server-1 2>&1')" && die "the secret is in the server log" || ok "secret not in the server log"

# --- 2. the first admin, then one click ----------------------------------------------------------
step "first admin (setup token), claim with one click"
setup=$(in_h sed -n 's/^HIVE_SETUP_TOKEN=//p' /opt/hive5/.env)
r=$(printf '{"token":"%s","email":"owner@example.com","name":"Owner","password":"correct horse battery staple"}' "$setup" | api POST /api/setup/admin)
[[ "$(status <<<"$r")" == 200 ]] || die "setup/admin: $r"
admin=$(field token <<<"$r")
admin_id=$(field user.id <<<"$r")
ok "first admin created"
r=$(api GET /api/runners/host "$admin")
[[ "$(field state <<<"$r")" == unclaimed && "$(field online <<<"$r")" == true && "$(field canClaim <<<"$r")" == true ]] && ok "GET /host: unclaimed, online, canClaim ($(field name <<<"$r"))" || die "host: $r"
[[ "$(api GET /api/runners/devices "$admin" | field devices | python3 -c 'import sys; print(sys.stdin.read().strip())')" == "[]" ]] && ok "no device while unclaimed (no runs)" || die "a device exists before the claim"
r=$(api POST /api/runners/host/claim "$admin" <<<'{}')
[[ "$(status <<<"$r")" == 200 && "$(field state <<<"$r")" == connecting ]] && ok "claim: connecting" || die "claim: $r"
[[ "$(api POST /api/runners/host/claim "$admin" <<<'{}' | status)" == 409 ]] && ok "a second claim is refused (409)" || die "claimed twice"
device=''
for _ in $(seq 1 40); do
  r=$(api GET /api/runners/devices "$admin")
  device=$(python3 -c 'import json,sys; ds=[d for d in json.loads(sys.stdin.read().split(" ",1)[1])["devices"] if d["online"]]; print(ds[0]["id"]+" "+ds[0]["ownerId"]+" "+str(ds[0].get("myDevice")) if ds else "")' <<<"$r")
  [[ -n "$device" ]] && break
  sleep 1
done
[[ -n "$device" ]] || { in_h journalctl -u hive5-runner --no-pager | tail -20; die "no device online after the claim"; }
read -r device_id owner my <<<"$device"
[[ "$owner" == "$admin_id" && "$my" == True ]] && ok "the host is online as the admin's own device (myDevice)" || die "device $device"
r=$(api GET /api/runners/host "$admin")
[[ "$(field state <<<"$r")" == claimed && "$(field deviceId <<<"$r")" == "$device_id" ]] && ok "GET /host: claimed, deviceId" || die "host after claim: $r"
in_h test ! -e /var/lib/hive5/core/host.secret && in_h test ! -e /var/lib/hive5/core/host-claim.conf && ok "host secret deleted after pairing" || die "host secret still there"
[[ "$(in_h stat -c '%U %a' /var/lib/hive5/core/runner.token)" == "hive5 600" ]] && ok "runner.token: hive5, 0600" || die "runner.token mode"
main=$(in_h systemctl show -p MainPID --value hive5-runner)
grep -q '^hive5 .*hive5-core daemon --foreground --runner' <<<"$(in_h ps -o user=,args= -p "$main")" && ok "the unit's main process is now the daemon, as hive5" || die "main process: $(in_h ps -o user=,args= -p "$main")"
audit=$(in_h sh -c "cd /opt/hive5 && docker compose exec -T hive-postgres psql -U hive -d hive -Atc \"SELECT action FROM audit_log WHERE action IN ('runner.host.claimed','runner.pairing_token.created','runner.device.paired') ORDER BY created_at\"")
[[ "$(tr '\n' ' ' <<<"$audit")" == "runner.pairing_token.created runner.host.claimed runner.device.paired " ]] && ok "audited: token created, host claimed, device paired" || die "audit: $audit"
in_h systemctl restart hive5-runner
sleep 3
for _ in $(seq 1 30); do
  [[ "$(api GET /api/runners/devices "$admin" | python3 -c 'import json,sys; print(any(d["online"] for d in json.loads(sys.stdin.read().split(" ",1)[1])["devices"]))')" == True ]] && break
  sleep 1
done
grep -q 'hive5-core daemon' <<<"$(in_h ps -o args= -p "$(in_h systemctl show -p MainPID --value hive5-runner)")" && ok "after a restart the paired runner starts the daemon directly" || die "restart"

# --- 3. a new host runner (--host-runner), removed in Hive5 ---------------------------------------
step "server.sh --host-runner after an uninstall; removed in Hive5"
in_h sh /runner.sh --uninstall --purge >/dev/null
out=$(in_h env HIVE5_BASE_URL="http://$mirror:8000" sh /server.sh --tag e2e --no-pull --timeout 300 --host-runner 2>&1) || { echo "$out"; die "server.sh --host-runner failed"; }
grep -q 'hive_host_' <<<"$out" && die "the host secret was printed" || ok "host secret never printed"
hash2=$(in_h sed -n 's/^HIVE_HOST_RUNNER_SECRET_HASH=//p' /opt/hive5/.env)
[[ "$hash2" =~ ^[0-9a-f]{64}$ && "$hash2" != "$hash" ]] && ok "a new host secret (new hash in .env)" || die "hash2 $hash2"
grep -q 'The first admin claims the runner on this host' <<<"$out" && ok "summary points the existing admin to the claim" || die "summary"
for _ in $(seq 1 40); do
  r=$(api GET /api/runners/host "$admin")
  [[ "$(field state <<<"$r")" == unclaimed && "$(field online <<<"$r")" == true ]] && break
  sleep 1
done
[[ "$(field state <<<"$r")" == unclaimed && "$(field online <<<"$r")" == true ]] && ok "GET /host: unclaimed and online again" || die "host: $r"
r=$(api POST /api/runners/host/remove "$admin" <<<'{}')
[[ "$(field state <<<"$r")" == removed ]] && ok "remove: removed" || die "remove: $r"
for _ in $(seq 1 30); do in_h systemctl is-active --quiet hive5-runner || break; sleep 1; done
in_h systemctl is-active --quiet hive5-runner && die "the runner still runs after the removal" || ok "the runner stopped"
[[ "$(in_h systemctl show -p ExecMainStatus --value hive5-runner)" == 4 ]] && ok "exit 4: no restart (RestartPreventExitStatus)" || die "exit status $(in_h systemctl show -p ExecMainStatus --value hive5-runner)"
in_h test ! -e /var/lib/hive5/core/host.secret && ok "the removed host's secret is deleted" || die "secret kept"
grep -q 'removed in Hive5' <<<"$(in_h journalctl -u hive5-runner --no-pager)" && ok "journal says why" || die "journal"
[[ "$(api POST /api/runners/host/claim "$admin" <<<'{}' | status)" == 409 ]] && ok "a removed host runner cannot be claimed" || die "claimed after removal"
grep -q 'hive_host_' <<<"$(in_h journalctl --no-pager)" && die "the secret is in the journal" || ok "secret not in the journal"

echo
echo "server.sh host runner e2e: $pass checks passed"
