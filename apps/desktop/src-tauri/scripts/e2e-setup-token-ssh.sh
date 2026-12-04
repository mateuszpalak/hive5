#!/usr/bin/env bash
# End-to-end test of "Read the setup token over SSH" (PLQ-585): the desktop app's Rust code
# (vps_probe / vps_trust_host / vps_read_setup_token, without the webview) against a throwaway
# Docker-in-Docker container with sshd, running fake Hive5 server containers in two compose
# projects: an installer-style /opt/hive5 (token in .env) and a repository-checkout style project
# (no token configured: the server logs one). Covers root, sudo -n, the docker group, sudo with a
# password, several servers, --dir, an admin that already exists, and a stopped server.
#
#   apps/desktop/src-tauri/scripts/e2e-setup-token-ssh.sh
#
# Needs docker (privileged containers) with the images docker:dind and node:26-bookworm-slim, and
# ssh, ssh-keygen and ssh-agent. Touches nothing but the container it starts. Never point the
# test at a real server: it reads that server's setup token.
#
# Environment: DOCKER (default docker), HIVE5_E2E_PORT (local ssh port, default 2299).
# shellcheck disable=SC2016 # the in_c scripts expand inside the container
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
crate=$(cd "$here/.." && pwd)
docker=${DOCKER:-docker}
port=${HIVE5_E2E_PORT:-2299}
node_image=node:26-bookworm-slim
c=hive5-setup-token-e2e-$$
work=$(mktemp -d "${TMPDIR:-/tmp}/hive5-setup-token-e2e.XXXXXX")
agent_pid=''
cleanup() {
  $docker rm -f "$c" >/dev/null 2>&1 || true
  if [[ -n "$agent_pid" ]]; then kill "$agent_pid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

pass=0
ok() { pass=$((pass + 1)); echo "  ok - $*"; }
in_c() { $docker exec "$c" sh -c "$1"; }
# put <local file> <path in the container>
put() { $docker exec -i "$c" sh -c 'cat >"$1"' put "$2" <"$1"; }

echo "== throwaway host $c (ssh on 127.0.0.1:$port)"
ssh-keygen -q -t ed25519 -N '' -C hive5-e2e -f "$work/id" >/dev/null
$docker run -d --privileged --name "$c" -p "127.0.0.1:$port:22" docker:dind >/dev/null
for _ in $(seq 60); do in_c 'docker info >/dev/null 2>&1' && break; sleep 1; done
in_c 'docker info >/dev/null'
$docker save "$node_image" | $docker exec -i "$c" docker load >/dev/null
put "$work/id.pub" /tmp/key.pub
in_c '
  set -e
  apk add --no-cache openssh sudo >/dev/null
  ssh-keygen -A >/dev/null
  for u in ops pw dk; do adduser -D -s /bin/sh "$u"; done
  sed -i -E "s/^(ops|dk):!/\1:*/" /etc/shadow
  echo "pw:a-password-the-app-never-sends" | chpasswd >/dev/null
  addgroup dk docker && chgrp docker /var/run/docker.sock && chmod 660 /var/run/docker.sock
  printf "ops ALL=(ALL) NOPASSWD: ALL\npw ALL=(ALL) ALL\n" >/etc/sudoers.d/hive5-e2e
  for h in /root /home/ops /home/pw /home/dk; do
    mkdir -p "$h/.ssh" && cp /tmp/key.pub "$h/.ssh/authorized_keys"
    chown -R "$(stat -c %U "$h"):$(stat -c %G "$h")" "$h/.ssh" && chmod 700 "$h/.ssh" && chmod 600 "$h/.ssh/authorized_keys"
  done
  # every scenario scans the host keys (connections that never log in): without this, OpenSSH 9.8+
  # penalizes the one source address all test connections come from and drops them
  printf "PerSourcePenalties no\n" >>/etc/ssh/sshd_config
  /usr/sbin/sshd
'

# a stand-in for hive-server: the token the way the real one picks it (env, secrets file, else a
# new one logged), and GET /api/setup until /data/admin exists
cat >"$work/server.js" <<'EOF'
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
let token = process.env.HIVE_SETUP_TOKEN || '';
const secrets = process.env.HIVE_SECRETS_FILE;
if (!token && secrets && fs.existsSync(secrets)) token = (/^HIVE_SETUP_TOKEN=(.*)$/m.exec(fs.readFileSync(secrets, 'utf8')) || [])[1] || '';
if (!token) {
  token = 'hive_setup_' + crypto.randomBytes(32).toString('base64url');
  console.log(JSON.stringify({ level: 40, msg: `Hive5 has no users yet. One-time setup token for the first admin (a new one is generated on every restart until then): ${token}` }));
}
http
  .createServer((req, res) => {
    if (req.url !== '/api/setup') return res.writeHead(404).end();
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ needsSetup: !fs.existsSync('/data/admin') }));
  })
  .listen(Number(process.env.PORT || 3560), '0.0.0.0');
EOF
cat >"$work/compose.yml" <<EOF
services:
  hive-server:
    image: $node_image
    command: ['node', '/srv/server.js']
    environment:
      PORT: '3560'
      HIVE_SETUP_TOKEN: \${HIVE_SETUP_TOKEN:-}
    volumes:
      - ./server.js:/srv/server.js:ro
EOF
# the repository's compose file: no HIVE_SETUP_TOKEN in the environment, the .env as a secrets file
cat >"$work/docker-compose.yml" <<EOF
services:
  hive-server:
    image: $node_image
    command: ['node', '/srv/server.js']
    environment:
      PORT: '3560'
      HIVE_SECRETS_FILE: /run/secrets/hive-env
    volumes:
      - ./server.js:/srv/server.js:ro
      - ./.env:/run/secrets/hive-env:ro
EOF
env_token=hive_setup_$(od -An -N 32 -tx1 /dev/urandom | tr -d ' \n')
printf 'HIVE_SETUP_TOKEN=%s\n' "$env_token" >"$work/opt.env"
printf 'POSTGRES_PASSWORD=x\n' >"$work/repo.env"
in_c 'mkdir -p /opt/hive5 /home/alice/hive'
put "$work/server.js" /opt/hive5/server.js
put "$work/compose.yml" /opt/hive5/compose.yml
put "$work/opt.env" /opt/hive5/.env
put "$work/server.js" /home/alice/hive/server.js
put "$work/docker-compose.yml" /home/alice/hive/docker-compose.yml
put "$work/repo.env" /home/alice/hive/.env
in_c 'chmod 600 /opt/hive5/.env && cd /opt/hive5 && docker compose up -d --wait >/dev/null 2>&1 || docker compose up -d >/dev/null'
sleep 2

fingerprint=$(in_c 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub' | awk '{print $2}')
sha() { printf '%s' "$1" | sha256sum | awk '{print $1}'; }

eval "$(ssh-agent -s)" >/dev/null
agent_pid=$SSH_AGENT_PID
ssh-add -q "$work/id"
(cd "$crate" && cargo test --locked --quiet --lib --no-run >/dev/null 2>&1)

# one scenario: the user, the install directory, what to expect
scenario() {
  local name=$1 user=$2 dir=$3 expect=$4
  if (cd "$crate" && HIVE5_E2E_HOST="$user@127.0.0.1:$port" HIVE5_E2E_FINGERPRINT="$fingerprint" HIVE5_E2E_KNOWN_HOSTS="$work/known_hosts" \
    HIVE5_E2E_DIR="$dir" HIVE5_E2E_EXPECT="$expect" cargo test --locked --quiet --lib -- --ignored --exact setup_token_ssh::tests::e2e_reads_the_token_over_ssh >"$work/out" 2>&1); then
    ok "$name"
  else
    sed 's/hive_setup_[A-Za-z0-9_-]*/hive_setup_***/g' "$work/out" | tail -20 >&2
    echo "  FAIL - $name" >&2
    exit 1
  fi
}

echo "== an installer-style server in /opt/hive5 (token in .env)"
scenario 'root: confirms the host key, reads the token' root '' "sha256:$(sha "$env_token")"
scenario 'sudo -n: reads the token' ops '' "sha256:$(sha "$env_token")"
scenario 'docker group, no sudo: reads the token' dk '' "sha256:$(sha "$env_token")"
scenario 'sudo with a password: refused, never asked' pw '' 'error:sudoPasswordRequired'

echo "== a second, repository-style server in /home/alice/hive (token only in its log)"
in_c 'cd /home/alice/hive && docker compose up -d >/dev/null 2>&1'
sleep 3
logged=$(in_c 'docker logs $(docker ps -q --filter label=com.docker.compose.project.working_dir=/home/alice/hive) 2>&1' | grep -o 'hive_setup_[A-Za-z0-9_-]*' | tail -n 1)
scenario 'several servers: asks for the directory' root '' 'error:severalServers'
scenario '--dir of the repository checkout: the logged token' root /home/alice/hive "sha256:$(sha "$logged")"
scenario '--dir /opt/hive5: the .env token' ops /opt/hive5 "sha256:$(sha "$env_token")"
scenario '--dir with no server: not found' root /srv/nothing 'error:noHive5Server'

echo "== the first admin exists, then the server stops"
in_c 'docker exec $(docker ps -q --filter label=com.docker.compose.project.working_dir=/opt/hive5) sh -c "mkdir -p /data && touch /data/admin"'
scenario 'already set up: no token' root /opt/hive5 'error:alreadySetUp'
in_c 'cd /opt/hive5 && docker compose stop >/dev/null 2>&1'
scenario 'stopped server: not ready' root /opt/hive5 'error:serverNotReady'

echo
echo "all $pass scenarios passed"
