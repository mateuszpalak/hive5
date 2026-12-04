#!/usr/bin/env bash
# End-to-end test of apps/landing/public/runner.sh (PLQ-506) in containers against a running
# throwaway Hive5 server: install + pairing with a one-time token + the systemd service, re-run,
# upgrade, a rejected token, uninstall (keep / purge), a tampered checksum, and an installation
# without systemd (--no-start) on the other CPU architecture, and pairing without any secret
# (device code, approved through the API as the approve screen does, PLQ-586).
#
#   HIVE5_TEST_SERVER=http://127.0.0.1:3591 packaging/core/test-runner-sh.sh <dist dir>
#
# <dist dir> is what packaging/core/release.sh wrote ($HIVE5_DIST/core: LATEST + <release>/).
# The server must be a throwaway one with ALLOW_DEV_LOGIN=1 and a fresh database (the first
# dev login becomes the org owner, who mints the pairing tokens). Never point it at a real server.
#
# Environment:
#   HIVE5_TEST_SERVER            the server as this machine reaches it (default http://127.0.0.1:3591)
#   HIVE5_TEST_SERVER_IN_DOCKER  the same server as a container reaches it
#                                (default: HIVE5_TEST_SERVER with host.docker.internal)
#   HIVE5_TEST_MIRROR_PORT       port of the local download mirror (default 3592)
#   HIVE5_TEST_DOCKER_NETWORK    a docker network for the test containers instead of reaching the
#                                host (for a host whose firewall drops container -> host traffic):
#                                the mirror then runs as a container on it, and the server must be
#                                reachable on it too (set HIVE5_TEST_SERVER_IN_DOCKER)
#   DOCKER                       docker command (default docker)
# shellcheck disable=SC2015,SC2001 # `A && ok || die` pairs; indented output
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
script=$repo/apps/landing/public/runner.sh
dist=${1:?usage: test-runner-sh.sh <dist dir with LATEST and <release>/>}
dist=$(cd "$dist" && pwd)
server=${HIVE5_TEST_SERVER:-http://127.0.0.1:3591}
server_in=${HIVE5_TEST_SERVER_IN_DOCKER:-$(printf '%s' "$server" | sed -E 's#//(127\.0\.0\.1|localhost)#//host.docker.internal#')}
mirror_port=${HIVE5_TEST_MIRROR_PORT:-3592}
mirror_in=http://host.docker.internal:$mirror_port
net=${HIVE5_TEST_DOCKER_NETWORK:-}
net_args=(--add-host host.docker.internal:host-gateway)
mirror_c=''
if [[ -n "$net" ]]; then
  net_args=(--network "$net")
  mirror_c=hive5-runner-e2e-mirror-$$
  mirror_in=http://$mirror_c:$mirror_port
fi
docker=${DOCKER:-docker}
release=$(head -n1 "$dist/LATEST")

work=$(mktemp -d "${TMPDIR:-/tmp}/hive5-runner-e2e.XXXXXX")
containers=()
mirror_pid=''
cleanup() {
  for c in "${containers[@]}"; do $docker rm -f "$c" >/dev/null 2>&1 || true; done
  if [[ -n "$mirror_pid" ]]; then kill "$mirror_pid" 2>/dev/null; wait "$mirror_pid" 2>/dev/null; fi || true
  rm -rf "$work"
}
trap cleanup EXIT

pass=0
ok() { pass=$((pass + 1)); echo "  ok - $*"; }
die() { echo "  FAIL - $*" >&2; exit 1; }
step() { echo; echo "== $*"; }

# --- server: an admin and pairing tokens ---------------------------------------------------------
curl -fsS "$server/api/health" >/dev/null || die "the test server $server does not answer"
admin=$(curl -fsS -X POST "$server/auth/dev-login" -H 'content-type: application/json' -d '{"email":"runner-e2e@example.com","name":"Runner E2E","client":"desktop"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
mint() { # [name] -> token on stdout
  local body='{}'
  [[ -n "${1:-}" ]] && body="{\"name\":\"$1\"}"
  curl -fsS -X POST "$server/api/runners/pairing-tokens" -H "authorization: Bearer $admin" -H 'content-type: application/json' -d "$body" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])'
}
device_online() { # <name> -> "true" / "false" / "" (no such device)
  curl -fsS "$server/api/runners/devices" -H "authorization: Bearer $admin" | python3 -c '
import json, sys
ds = [d for d in json.load(sys.stdin)["devices"] if d["name"] == sys.argv[1]]
print(str(ds[-1]["online"]).lower() if ds else "")' "$1"
}
wait_online() { # <name> <want true|false>
  for _ in $(seq 1 40); do
    [[ "$(device_online "$1")" == "$2" ]] && return 0
    sleep 0.5
  done
  return 1
}

# --- download mirror: <mirror>/download/core/... --------------------------------------------------
mkdir -p "$work/mirror/download"
cp -R "$dist" "$work/mirror/download/core"
if [[ -n "$net" ]]; then
  chmod -R a+rX "$work"
  containers+=("$mirror_c")
  $docker run -d --name "$mirror_c" --network "$net" -v "$work/mirror:/srv:ro" python:3-alpine \
    python3 -m http.server "$mirror_port" --directory /srv >/dev/null
  mirror_get() { $docker exec "$mirror_c" wget -q -O- "http://127.0.0.1:$mirror_port/download/core/LATEST"; }
else
  python3 -m http.server "$mirror_port" --bind 127.0.0.1 --directory "$work/mirror" >"$work/mirror.log" 2>&1 &
  mirror_pid=$!
  mirror_get() { curl -fsS "http://127.0.0.1:$mirror_port/download/core/LATEST"; }
fi
for _ in $(seq 1 20); do mirror_get >/dev/null 2>&1 && break; sleep 0.25; done
mirror_get >/dev/null || die "mirror did not start"

# --- images ---------------------------------------------------------------------------------------
step "images"
cat >"$work/Dockerfile.systemd" <<'EOF'
FROM debian:bookworm
RUN apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends \
      systemd systemd-sysv dbus curl ca-certificates git bubblewrap procps python3 >/dev/null \
    && rm -rf /var/lib/apt/lists/* \
    && systemctl mask systemd-logind.service getty.target console-getty.service
# a stand-in Claude Code CLI (the real one needs a login); hive5-core only resolves it here
RUN printf '#!/bin/sh\necho "2.0.0 (Claude Code)"\n' >/usr/local/bin/claude && chmod 755 /usr/local/bin/claude
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
EOF
$docker build -q -t hive5-runner-e2e-systemd -f "$work/Dockerfile.systemd" "$work" >/dev/null
ok "debian:bookworm image with systemd, git, bubblewrap"

# --- systemd container (native architecture) ------------------------------------------------------
c=hive5-runner-e2e-$$
containers+=("$c")
$docker run -d --name "$c" --privileged --cgroupns=host --tmpfs /run --tmpfs /run/lock \
  "${net_args[@]}" -v "$script:/runner.sh:ro" hive5-runner-e2e-systemd >/dev/null
for _ in $(seq 1 40); do
  state=$($docker exec "$c" systemctl is-system-running 2>/dev/null || true)
  [[ "$state" == running || "$state" == degraded ]] && break
  sleep 0.5
done
in_c() { $docker exec -i -e HIVE5_BASE_URL="$mirror_in" "$c" "$@"; }
arch=$(in_c uname -m)
$docker exec "$c" sh -c 'mkdir -p /srv/demo && cd /srv/demo && git init -q && chmod -R 0777 /srv/demo'

step "install + pair with a one-time token (stdin), systemd, $arch"
token=$(mint "e2e-vps")
out=$(printf '%s\n' "$token" | in_c sh /runner.sh --server "$server_in" --token-stdin --project proj-demo=/srv/demo 2>&1) || { echo "$out"; die "install failed"; }
echo "$out" | sed 's/^/    | /'
grep -qF "$token" <<<"$out" && die "the token was printed" || ok "token never printed"
{ in_c test -x /usr/local/bin/hive5-core; } || die "binary installed: $(in_c hive5-core --version)"; ok "binary installed: $(in_c hive5-core --version)"
{ [[ "$(in_c cat /var/lib/hive5/.hive5-runner-release)" == "$release" ]]; } || die "release marker $release"; ok "release marker $release"
{ in_c id hive5 >/dev/null; } || die "system user hive5: $(in_c id hive5)"; ok "system user hive5: $(in_c id hive5)"
{ [[ "$(in_c stat -c '%U %a' /var/lib/hive5/core/runner.token)" == "hive5 600" ]]; } || die "runner.token owned by hive5, 0600"; ok "runner.token owned by hive5, 0600"
{ in_c grep -q '"proj-demo": "/srv/demo"' /var/lib/hive5/core/runner.json; } || die "project mapping stored"; ok "project mapping stored"
{ in_c grep -q '"sandbox": "auto"' /var/lib/hive5/core/config.json; } || die "config.json: sandbox auto"; ok "config.json: sandbox auto"
{ in_c systemctl is-enabled --quiet hive5-runner && in_c systemctl is-active --quiet hive5-runner; } || die "hive5-runner.service enabled and active"; ok "hive5-runner.service enabled and active"
unit=$(in_c systemctl cat hive5-runner)
for line in 'User=hive5' 'After=network-online.target' 'Wants=network-online.target' 'Restart=on-failure' 'RestartPreventExitStatus=2 3 4' \
  'ExecStart=/usr/local/bin/hive5-core daemon --foreground --runner' 'Environment=HIVE5_CORE_STATE_DIR=/var/lib/hive5/core' \
  'NoNewPrivileges=yes' 'ProtectSystem=full' 'PrivateTmp=yes' 'Delegate=yes' 'Environment=HIVE5_CORE_CGROUP=delegated' 'WantedBy=multi-user.target'; do
  grep -qxF "$line" <<<"$unit" || die "unit is missing: $line"
done
ok "unit has the expected settings"
verify=$(in_c systemd-analyze verify /etc/systemd/system/hive5-runner.service 2>&1 || true)
grep -i 'hive5-runner' <<<"$verify" && die "systemd-analyze verify complained" || ok "systemd-analyze verify: clean"
{ [[ "$(in_c ps -o user= -p "$(in_c systemctl show -p MainPID --value hive5-runner)")" == hive5 ]]; } || die "daemon runs as hive5"; ok "daemon runs as hive5"
wait_online e2e-vps true && ok "device 'e2e-vps' is online on the server (paired, /ws/runner connected)" || die "device not online"

# bubblewrap inside the unit's sandboxing (same properties as the unit)
props=()
while IFS= read -r l; do props+=(-p "$l"); done < <(grep -E '^(NoNewPrivileges|CapabilityBoundingSet|ProtectSystem|PrivateTmp|ProtectControlGroups|ProtectKernelModules|RestrictRealtime|RestrictSUIDSGID|LockPersonality|RestrictAddressFamilies|User|Group|UMask)=' <<<"$unit")
if in_c systemd-run --wait --pipe --quiet "${props[@]}" bwrap --die-with-parent --unshare-all --share-net --ro-bind / / --dev /dev --proc /proc true; then
  ok "bwrap sandbox works under the unit's hardening"
else
  in_c bwrap --die-with-parent --unshare-all --share-net --ro-bind / / --dev /dev --proc /proc true 2>&1 | sed 's/^/    | /' || true
  echo "  note - bwrap does not work in this container even without the unit (no user namespaces for nested containers); not counted"
fi
in_c journalctl -u hive5-runner --no-pager | grep -q 'bwrap sandbox does not work' && echo "  note - the daemon reports bwrap unavailable in this container" || true

step "re-run with the same (now used) token: idempotent"
pid1=$(in_c systemctl show -p MainPID --value hive5-runner)
out=$(printf '%s\n' "$token" | in_c sh /runner.sh --server "$server_in" --token-stdin --project proj-demo=/srv/demo 2>&1) || { echo "$out"; die "re-run failed"; }
{ grep -q 'already paired' <<<"$out"; } || die "kept the pairing"; ok "kept the pairing"
{ grep -q 'is installed already' <<<"$out"; } || die "no download for the same release"; ok "no download for the same release"
pid2=$(in_c systemctl show -p MainPID --value hive5-runner)
[[ "$pid1" == "$pid2" ]] && ok "service not restarted (nothing changed)" || die "service restarted without a change"

step "a used token with --repair is rejected (exit 4)"
set +e
out=$(printf '%s\n' "$token" | in_c sh /runner.sh --server "$server_in" --token-stdin --repair 2>&1)
code=$?
set -e
[[ $code == 4 ]] && grep -q 'rejected the pairing token' <<<"$out" && ok "exit 4 with a clear message" || { echo "$out"; die "expected exit 4, got $code"; }
{ in_c systemctl is-active --quiet hive5-runner; } || die "the running runner is untouched"; ok "the running runner is untouched"

step "upgrade to a newly published release"
new=$release.1
mkdir -p "$work/mirror/download/core/$new"
cp "$dist/$release"/* "$work/mirror/download/core/$new/"
echo "$new" >"$work/mirror/download/core/LATEST"
out=$(in_c sh /runner.sh --upgrade 2>&1) || { echo "$out"; die "upgrade failed"; }
echo "$out" | grep -E 'downloading|checksum|installed|restarting' | sed 's/^/    | /'
{ [[ "$(in_c cat /var/lib/hive5/.hive5-runner-release)" == "$new" ]]; } || die "release marker now $new"; ok "release marker now $new"
pid3=$(in_c systemctl show -p MainPID --value hive5-runner)
{ [[ "$pid3" != "$pid2" && "$pid3" != 0 ]]; } || die "service restarted on the new binary (pid $pid2 -> $pid3)"; ok "service restarted on the new binary (pid $pid2 -> $pid3)"
{ wait_online e2e-vps true; } || die "device online again after the upgrade"; ok "device online again after the upgrade"

step "uninstall, keeping the state"
out=$(in_c sh /runner.sh --uninstall 2>&1) || { echo "$out"; die "uninstall failed"; }
{ in_c test ! -e /etc/systemd/system/hive5-runner.service && in_c test ! -e /usr/local/bin/hive5-core; } || die "unit and binary removed"; ok "unit and binary removed"
{ in_c test -s /var/lib/hive5/core/runner.token; } || die "pairing kept in /var/lib/hive5"; ok "pairing kept in /var/lib/hive5"
{ wait_online e2e-vps false; } || die "device offline on the server"; ok "device offline on the server"

step "reinstall without a token reuses the pairing"
out=$(in_c sh /runner.sh --server "$server_in" 2>&1) || { echo "$out"; die "reinstall failed"; }
{ grep -q 'already paired' <<<"$out" && in_c systemctl is-active --quiet hive5-runner; } || die "active again with the old pairing"; ok "active again with the old pairing"
{ wait_online e2e-vps true; } || die "device online"; ok "device online"

step "uninstall --purge"
out=$(in_c sh /runner.sh --uninstall --purge 2>&1) || { echo "$out"; die "purge failed"; }
{ in_c test ! -e /var/lib/hive5 && ! in_c id hive5 >/dev/null 2>&1; } || die "state and user removed"; ok "state and user removed"

# --- no systemd, other architecture, token from the environment ---------------------------------
other=linux/amd64
[[ "$arch" == x86_64 ]] && other=linux/arm64
# the other architecture runs emulated; without emulation in this docker, use the native one
if ! $docker run --rm --platform "$other" ubuntu:24.04 true >/dev/null 2>&1; then
  echo "  note - no emulation for $other in this docker: the no-systemd install runs on the native architecture"
  other=$([[ "$arch" == x86_64 ]] && echo linux/amd64 || echo linux/arm64)
fi
step "ubuntu:24.04 without systemd (--no-start), $other, token via HIVE5_PAIRING_TOKEN"
c2=hive5-runner-e2e-ubuntu-$$
containers+=("$c2")
$docker run -d --name "$c2" --platform "$other" "${net_args[@]}" -v "$script:/runner.sh:ro" ubuntu:24.04 sleep infinity >/dev/null
$docker exec "$c2" sh -c 'apt-get update -q >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends curl ca-certificates >/dev/null'
token2=$(mint "e2e-ubuntu")
out=$($docker exec -e HIVE5_BASE_URL="$mirror_in" -e HIVE5_PAIRING_TOKEN="$token2" "$c2" sh /runner.sh --server "$server_in" --no-start --name ignored-name 2>&1) || { echo "$out"; die "install failed"; }
echo "$out" | sed 's/^/    | /'
grep -qF "$token2" <<<"$out" && die "token printed" || ok "token never printed"
"$docker" exec "$c2" hive5-core --version >/dev/null || die "hive5-core does not run"; ok "architecture $($docker exec "$c2" uname -m): $($docker exec "$c2" hive5-core --version)"
{ $docker exec "$c2" test -f /etc/systemd/system/hive5-runner.service; } || die "unit written (not started)"; ok "unit written (not started)"
{ grep -q 'Missing: the Claude Code CLI' <<<"$out" && grep -q 'Missing: git' <<<"$out" && grep -q 'bubblewrap is missing' <<<"$out"; } || die "explains the missing claude, git, bubblewrap (nothing installed without --install-deps)"; ok "explains the missing claude, git, bubblewrap (nothing installed without --install-deps)"
$docker exec "$c2" sh -c 'command -v git || command -v bwrap' >/dev/null && die "dependencies were installed without --install-deps" || true
# the token's name wins over --name
{ $docker exec "$c2" grep -q '"name": "e2e-ubuntu"' /var/lib/hive5/core/runner.json; } || die "device name from the token"; ok "device name from the token"
# start the daemon the way the unit does, check that the server sees it
$docker exec -d "$c2" runuser -u hive5 -- env -i HOME=/var/lib/hive5 HIVE5_CORE_STATE_DIR=/var/lib/hive5/core PATH=/usr/local/bin:/usr/bin:/bin /usr/local/bin/hive5-core daemon --foreground --runner
wait_online e2e-ubuntu true && ok "device online with the unit's ExecStart" || die "ubuntu device not online"

step "pair without any secret (device code, PLQ-586): curl | sh, approve in Hive5"
c4=hive5-runner-e2e-code-$$
containers+=("$c4")
$docker run -d --name "$c4" "${net_args[@]}" -v "$script:/runner.sh:ro" ubuntu:24.04 sleep infinity >/dev/null
$docker exec "$c4" sh -c 'apt-get update -q >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends curl ca-certificates >/dev/null'
# the browser's command is `curl -fsSL .../runner.sh | sudo sh -s -- --server URL [--name N]`: the
# script arrives on stdin, as here (root in the container, so no sudo)
# shellcheck disable=SC2016 # expanded inside the container
$docker exec -d -e HIVE5_BASE_URL="$mirror_in" -e SERVER="$server_in" "$c4" \
  sh -c 'cat /runner.sh | sh -s -- --server "$SERVER" --name e2e-code --no-start >/tmp/pair.log 2>&1; echo $? >/tmp/pair.exit'
code=''
for _ in $(seq 1 120); do
  code=$($docker exec "$c4" sh -c 'cat /tmp/pair.log 2>/dev/null' | grep -oE '[A-Z0-9]{4}-[A-Z0-9]{4}' | tail -n1 || true)
  [[ -n "$code" ]] && break
  sleep 0.5
done
log=$($docker exec "$c4" cat /tmp/pair.log)
echo "$log" | sed 's/^/    | /'
[[ -n "$code" ]] || die "no pairing code printed"
{ grep -q 'approve this machine in Hive5' <<<"$log"; } || die "runner.sh asks to approve in Hive5"; ok "runner.sh asks to approve in Hive5 (code $code)"
{ grep -qE "(Approve in Hive5: |open:).*/settings\?tab=devices&pair=$code" <<<"$log" || grep -qF "pair=$code" <<<"$log"; } || die "the approve link carries the code"; ok "the approve link carries the code"
grep -qE 'hive_(rpt|dev|pair)_' <<<"$log" && die "a token was printed" || ok "no token in the output"
# what the approve screen shows: name, system, requesting address
info=$(curl -fsS "$server/api/runners/pairings/$code" -H "authorization: Bearer $admin")
python3 -c '
import json, sys
p = json.loads(sys.argv[1])["pairing"]
assert p["name"] == "e2e-code" and p["os"] == "Linux" and p["status"] == "pending" and p["requesterIp"], p
print("    | approve screen: %s, %s, hive5-core %s, from %s" % (p["name"], p["os"], p["runnerVersion"], p["requesterIp"]))' "$info" || die "pairing details"
ok "the approve screen gets name, OS and the requester address"
# approving needs a signed-in person
anon=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$server/api/runners/pairings/approve" -H 'content-type: application/json' -d "{\"userCode\":\"$code\"}")
[[ "$anon" == 401 || "$anon" == 403 ]] && ok "approving without a session is refused ($anon)" || die "anonymous approve answered $anon"
curl -fsS -X POST "$server/api/runners/pairings/approve" -H "authorization: Bearer $admin" -H 'content-type: application/json' \
  -d "{\"userCode\":\"$code\",\"useAsMyDevice\":true}" >/dev/null || die "approve failed"
for _ in $(seq 1 60); do
  [[ -n "$($docker exec "$c4" sh -c 'cat /tmp/pair.exit 2>/dev/null' || true)" ]] && break
  sleep 0.5
done
[[ "$($docker exec "$c4" cat /tmp/pair.exit)" == 0 ]] || { $docker exec "$c4" cat /tmp/pair.log; die "runner.sh did not finish after the approval"; }
ok "runner.sh finished after the approval"
{ [[ "$($docker exec "$c4" stat -c '%U %a' /var/lib/hive5/core/runner.token)" == "hive5 600" ]]; } || die "device token stored for hive5, 0600"; ok "device token stored for hive5, 0600"
$docker exec -d "$c4" runuser -u hive5 -- env -i HOME=/var/lib/hive5 HIVE5_CORE_STATE_DIR=/var/lib/hive5/core PATH=/usr/local/bin:/usr/bin:/bin /usr/local/bin/hive5-core daemon --foreground --runner
wait_online e2e-code true || die "device-code device not online"
owner=$(curl -fsS "$server/api/runners/devices" -H "authorization: Bearer $admin" | python3 -c '
import json, sys
ds = json.load(sys.stdin)["devices"]
code = [d for d in ds if d["name"] == "e2e-code"][-1]
admin = [d for d in ds if d["name"] == "e2e-ubuntu"][-1]  # paired with the admin'"'"'s token: owned by the admin
assert code["ownerId"] == admin["ownerId"] and code.get("myDevice") is not False, code
print(code.get("ownerName") or code["ownerId"])') || die "owner of the device-code device"
ok "device 'e2e-code' is online and belongs to the approver ($owner), as their own device"

step "tampered download is refused"
c3=hive5-runner-e2e-bad-$$
containers+=("$c3")
mkdir -p "$work/mirror/download/core/9.9.9"
cp "$dist/$release"/hive5-core-* "$work/mirror/download/core/9.9.9/"
sed 's/^./0/' "$dist/$release/SHA256SUMS" | sed 's/^0/f/' >"$work/mirror/download/core/9.9.9/SHA256SUMS"
echo 9.9.9 >"$work/mirror/download/core/LATEST"
$docker run -d --name "$c3" "${net_args[@]}" -v "$script:/runner.sh:ro" ubuntu:24.04 sleep infinity >/dev/null
$docker exec "$c3" sh -c 'apt-get update -q >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends curl ca-certificates >/dev/null'
set +e
out=$($docker exec -e HIVE5_BASE_URL="$mirror_in" "$c3" sh /runner.sh --server "$server_in" --no-start 2>&1)
code=$?
set -e
[[ $code != 0 ]] && grep -q 'checksum mismatch' <<<"$out" && ok "checksum mismatch: exit $code" || { echo "$out"; die "tampered binary accepted"; }
{ $docker exec "$c3" test ! -e /usr/local/bin/hive5-core; } || die "nothing installed"; ok "nothing installed"

echo
echo "runner.sh e2e: $pass checks passed"
