#!/usr/bin/env bash
# End-to-end test of "Set up on your own server (VPS)" over SSH (PLQ-588): the desktop app's Rust
# code (vps_probe / vps_trust_host / vps_install_server / vps_read_setup_token, without the
# webview) against a throwaway Docker-in-Docker container with sshd. The real bundled server.sh and
# compose.yml install the real Hive5 server image and Postgres in it; then the setup token read
# over SSH must be the one in /opt/hive5/.env, and it must create the first admin over HTTP.
#
#   apps/desktop/src-tauri/scripts/e2e-server-install-ssh.sh
#
# Needs docker (privileged containers) with the images docker:dind, pgvector/pgvector:pg17 and a
# Hive5 server image (HIVE5_E2E_IMAGE, default ghcr.io/mateuszpalak/hive5-server:latest; a locally
# built hive-server:latest works too, it is only read with `docker save`), and ssh, ssh-keygen,
# ssh-agent and curl. Inside the throwaway host the image is preloaded under the name compose.yml
# uses and `docker compose pull` is skipped (the published image may not be public yet); everything
# else is the real install. A fake `tailscale` stands in for the tailnet scenario. Touches nothing
# but the container it starts. Never point the test at a real server.
#
# Environment: DOCKER (default docker), HIVE5_E2E_PORT (local ssh port, default 2298),
# HIVE5_E2E_IMAGE (the server image to preload).
# shellcheck disable=SC2016,SC2015 # in_c scripts expand inside the container; `check && ok || fail`: ok never fails
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
crate=$(cd "$here/.." && pwd)
docker=${DOCKER:-docker}
port=${HIVE5_E2E_PORT:-2298}
web_port=$((port + 1))
image=${HIVE5_E2E_IMAGE:-ghcr.io/mateuszpalak/hive5-server:latest}
published=ghcr.io/mateuszpalak/hive5-server:latest
c=hive5-server-ssh-e2e-$$
work=$(mktemp -d "${TMPDIR:-/tmp}/hive5-server-ssh-e2e.XXXXXX")
agent_pid=''
tunnel_pid=''
cleanup() {
  if [[ -n "$tunnel_pid" ]]; then kill "$tunnel_pid" 2>/dev/null || true; fi
  $docker rm -f "$c" >/dev/null 2>&1 || true
  if [[ -n "$agent_pid" ]]; then kill "$agent_pid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

pass=0
ok() { pass=$((pass + 1)); echo "  ok - $*"; }
fail() {
  echo "  FAIL - $*" >&2
  exit 1
}
in_c() { $docker exec "$c" sh -c "$1"; }
put() { $docker exec -i "$c" sh -c 'cat >"$1"' put "$2" <"$1"; }
sha() { printf '%s' "$1" | sha256sum | awk '{print $1}'; }

echo "== throwaway host $c (ssh on 127.0.0.1:$port)"
ssh-keygen -q -t ed25519 -N '' -C hive5-e2e -f "$work/id" >/dev/null
$docker run -d --privileged --name "$c" -p "127.0.0.1:$port:22" docker:dind >/dev/null
for _ in $(seq 60); do in_c 'docker info >/dev/null 2>&1' && break; sleep 1; done
in_c 'docker info >/dev/null'
echo "== preloading $image and pgvector/pgvector:pg17 (a few minutes)"
$docker save pgvector/pgvector:pg17 | $docker exec -i "$c" docker load >/dev/null
$docker save "$image" | $docker exec -i "$c" docker load >/dev/null
[[ "$image" == "$published" ]] || in_c "docker tag '$image' '$published'"
put "$work/id.pub" /tmp/key.pub
in_c '
  set -e
  apk add --no-cache openssh sudo >/dev/null
  ssh-keygen -A >/dev/null
  for u in ops pw; do adduser -D -s /bin/sh "$u"; done
  sed -i -E "s/^ops:!/ops:*/" /etc/shadow
  echo "pw:a-password-the-app-never-sends" | chpasswd >/dev/null
  printf "ops ALL=(ALL) NOPASSWD: ALL\npw ALL=(ALL) ALL\n" >/etc/sudoers.d/hive5-e2e
  for h in /root /home/ops /home/pw; do
    mkdir -p "$h/.ssh" && cp /tmp/key.pub "$h/.ssh/authorized_keys"
    chown -R "$(stat -c %U "$h"):$(stat -c %G "$h")" "$h/.ssh" && chmod 700 "$h/.ssh" && chmod 600 "$h/.ssh/authorized_keys"
  done
  # the command line wins over the distribution config: many key scans from one address, and a
  # local forward for the HTTP check below
  /usr/sbin/sshd -o PerSourcePenalties=no -o AllowTcpForwarding=local
  # the image is preloaded: "docker compose pull" is skipped, every other docker call is real
  mv /usr/local/bin/docker /usr/local/bin/docker.real
  printf "#!/bin/sh\nif [ \"\$1\" = compose ]; then for a in \"\$@\"; do [ \"\$a\" = pull ] && { echo \"e2e: pull skipped (image preloaded)\"; exit 0; }; done; fi\nexec /usr/local/bin/docker.real \"\$@\"\n" >/usr/local/bin/docker
  chmod 755 /usr/local/bin/docker
'

fingerprint=$(in_c 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub' | awk '{print $2}')
eval "$(ssh-agent -s)" >/dev/null
agent_pid=$SSH_AGENT_PID
ssh-add -q "$work/id"
(cd "$crate" && cargo test --locked --quiet --lib --no-run >/dev/null 2>&1)

# one install: user, public URL (empty: the tailnet), install Docker (0/1), expected result
install() {
  local name=$1 user=$2 url=$3 docker_flag=$4 expect=$5
  rm -f "$work/token.sha"
  if (cd "$crate" && HIVE5_E2E_HOST="$user@127.0.0.1:$port" HIVE5_E2E_FINGERPRINT="$fingerprint" HIVE5_E2E_KNOWN_HOSTS="$work/known_hosts" \
    HIVE5_E2E_PUBLIC_URL="$url" HIVE5_E2E_INSTALL_DOCKER="$docker_flag" HIVE5_E2E_EXPECT="$expect" HIVE5_E2E_TOKEN_OUT="$work/token.sha" \
    cargo test --locked --quiet --lib -- --ignored --exact --nocapture server_ssh::tests::e2e_installs_the_server_over_ssh >"$work/out" 2>&1); then
    ok "$name"
  else
    sed 's/hive_setup_[A-Za-z0-9_-]*/hive_setup_***/g' "$work/out" | tail -40 >&2
    fail "$name"
  fi
}
env_token() { in_c 'sed -n "s/^HIVE_SETUP_TOKEN=//p" /opt/hive5/.env | tail -n 1'; }

echo "== no sudo password is ever sent"
install 'sudo with a password: stops before anything is installed' pw https://hive.e2e.test 0 error:sudoPasswordRequired
in_c '[ ! -e /opt/hive5 ]' && ok 'nothing was installed' || fail 'something was installed'

echo "== sudo -n, own https address: the real install with the bundled server.sh and compose.yml"
install 'installs the server, reads the setup token over SSH' ops https://hive.e2e.test 0 ok
[[ "$(cat "$work/token.sha")" == "$(sha "$(env_token)")" ]] && ok 'the token read over SSH is the one in /opt/hive5/.env' || fail 'token mismatch'
grep -q 'e2e: pull skipped' "$work/out" && ok 'pull skipped (preloaded image), as announced' || fail 'pull was not skipped'
! grep -qE 'hive_setup_[A-Za-z0-9_-]{4,}' "$work/out" && ok 'no setup token in the streamed output' || fail 'setup token in the output'
in_c '[ "$(stat -c %a /opt/hive5/.env)" = 600 ] && grep -qx "HIVE_PUBLIC_URL=https://hive.e2e.test" /opt/hive5/.env && grep -qx "HIVE_BIND=127.0.0.1" /opt/hive5/.env' && ok '.env is 0600 with the public URL, bound to 127.0.0.1' || fail '.env'
$docker exec "$c" cat /opt/hive5/compose.yml | cmp -s - "$crate/../../landing/public/compose.yml" && ok 'compose.yml is the bundled one (nothing downloaded)' || fail 'compose.yml differs'
in_c '[ "$(docker inspect --format "{{.State.Health.Status}}" "$(docker ps -q --filter label=com.docker.compose.service=hive-server)")" = healthy ]' && ok 'hive-server is healthy' || fail 'not healthy'

echo "== running it again (root) is the upgrade: same secrets and token"
before=$(sha "$(env_token)")
install 'root: runs again' root https://hive.e2e.test 1 ok
[[ "$(cat "$work/token.sha")" == "$before" && "$(sha "$(env_token)")" == "$before" ]] && ok 'the setup token did not change' || fail 'token changed'

echo "== the token creates the first admin over HTTP (through an ssh tunnel to 127.0.0.1:3000)"
ssh -N -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$work/known_hosts" -o ExitOnForwardFailure=yes \
  -L "127.0.0.1:$web_port:127.0.0.1:3000" -p "$port" root@127.0.0.1 &
tunnel_pid=$!
for _ in $(seq 30); do curl -fsS "http://127.0.0.1:$web_port/api/setup" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "http://127.0.0.1:$web_port/api/setup" | grep -q '"needsSetup":true' && ok 'the server waits for its first admin' || fail 'needsSetup'
(umask 077 && printf '{"token":"%s","email":"ada@example.com","name":"Ada","password":"correct horse battery staple"}' "$(env_token)" >"$work/admin.json")
code=$(curl -sS -o /dev/null -w '%{http_code}' -H 'content-type: application/json' --data @"$work/admin.json" "http://127.0.0.1:$web_port/api/setup/admin")
rm -f "$work/admin.json"
[[ "$code" == 200 || "$code" == 201 ]] && ok "the first admin was created with the token (HTTP $code)" || fail "admin setup returned HTTP $code"
curl -fsS "http://127.0.0.1:$web_port/api/setup" | grep -q '"needsSetup":false' && ok 'the server has its admin now' || fail 'still needs setup'
kill "$tunnel_pid" 2>/dev/null || true
tunnel_pid=''

echo "== a tailnet address (fake tailscale): tailscale serve publishes 127.0.0.1:3000"
cat >"$work/tailscale" <<'EOF'
#!/bin/sh
case $1 in
  status) printf '{\n  "BackendState": "Running",\n  "CertDomains": [\n    "hive.example-a.ts.net"\n  ]\n}\n' ;;
  serve)
    if [ "$2" = status ]; then
      cat /tmp/serve 2>/dev/null || echo 'No serve config'
    else
      echo "$*" >>/tmp/serve.calls
      printf 'https://hive.example-a.ts.net (tailnet only)\n|-- / proxy %s\n' "$3" >/tmp/serve
    fi
    ;;
esac
EOF
put "$work/tailscale" /usr/local/bin/tailscale
in_c 'chmod 755 /usr/local/bin/tailscale'
install 'installs with the tailnet certificate name and publishes it' root '' 0 ok-tailnet
in_c 'grep -qx "serve --bg http://127.0.0.1:3000" /tmp/serve.calls && grep -qx "HIVE_PUBLIC_URL=https://hive.example-a.ts.net" /opt/hive5/.env' && ok 'tailscale serve --bg http://127.0.0.1:3000, HIVE_PUBLIC_URL is the ts.net name' || fail 'tailscale serve'
install 'again: already published, not published twice' root '' 0 ok-tailnet
[[ "$(in_c 'wc -l </tmp/serve.calls' | tr -d ' ')" == 1 ]] && ok 'tailscale serve ran once' || fail 'tailscale serve ran twice'
in_c 'printf "https://hive.example-a.ts.net\n|-- / proxy http://127.0.0.1:8080\n" >/tmp/serve'
install 'something else is published: left alone' root '' 0 error:tailscaleServeBusy

echo "== $pass checks passed"
