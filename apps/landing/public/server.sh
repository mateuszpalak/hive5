#!/bin/sh
# Hive5 server installer for a Linux VPS with Docker (https://hive5.run/server.sh), PLQ-525.
#
# Sets up the self-hosted stack from docs/SELF-HOSTING.md: downloads compose.yml, writes a .env
# with random secrets and a one-time setup token, starts the containers, waits until the server is
# healthy and prints the server address and, while there is no admin yet, a setup link for the
# Hive5 app (the one-time token rides in the link's #fragment, which browsers never send).
#
#   curl -fsSL https://hive5.run/server.sh | sudo sh
#   curl -fsSL https://hive5.run/server.sh | sudo sh -s -- --url https://hive.example.com
#
# Options:
#   --dir DIR        install directory (default /opt/hive5); holds compose.yml and .env
#   --url URL        public address of the server (https://... of your proxy), HIVE_PUBLIC_URL
#   --port PORT      host port of the server (default 3000), HIVE_PORT
#   --bind ADDR      host address the port is published on (default 127.0.0.1 = this machine only;
#                    0.0.0.0 = every interface, plain HTTP: only behind a firewall), HIVE_BIND
#   --tag TAG        image tag: latest (default) or a release version such as 0.1.0, HIVE_IMAGE_TAG
#   --no-pull        do not pull images (use the ones already on this machine)
#   --timeout SEC    how long to wait for the server to become healthy (default 300)
#   --install-docker when Docker or its compose plugin is missing, install them from the Linux
#                    distribution's packages (apt, dnf or pacman) first; needs root
#
# Environment:
#   HIVE5_BASE_URL   where to download compose.yml from (default https://hive5.run), for testing
#
# Needs Docker with the compose plugin (installed only when you pass --install-docker), and root or
# a user in the docker group. Safe to run again: an existing .env and the data volumes are kept (--url, --port, --bind
# and --tag passed again change only those keys), compose.yml is updated and the images are pulled
# and restarted, so a re-run is also the upgrade. The Postgres password and the session secret are
# never printed; the setup token is printed only while the server still waits for its first admin.
# Exit codes: 0 ok, 1 error, 2 usage.
# Nothing runs until the whole script has been downloaded: all work happens in main(), called on
# the last line.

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
    printf 'hive5: %s (see the options at the top of server.sh)\n' "$*" >&2
    exit 2
  }

  # --- options --------------------------------------------------------------------------------
  dir=/opt/hive5
  url=''
  port=''
  bind=''
  tag=''
  pull=1
  timeout=300
  install_docker=0
  while [ $# -gt 0 ]; do
    case $1 in
      --dir) [ $# -ge 2 ] || usage "--dir needs a directory"; dir=$2; shift 2 ;;
      --dir=*) dir=${1#*=}; shift ;;
      --url) [ $# -ge 2 ] || usage "--url needs an address"; url=$2; shift 2 ;;
      --url=*) url=${1#*=}; shift ;;
      --port) [ $# -ge 2 ] || usage "--port needs a number"; port=$2; shift 2 ;;
      --port=*) port=${1#*=}; shift ;;
      --bind) [ $# -ge 2 ] || usage "--bind needs an address"; bind=$2; shift 2 ;;
      --bind=*) bind=${1#*=}; shift ;;
      --tag) [ $# -ge 2 ] || usage "--tag needs a tag"; tag=$2; shift 2 ;;
      --tag=*) tag=${1#*=}; shift ;;
      --no-pull) pull=0; shift ;;
      --timeout) [ $# -ge 2 ] || usage "--timeout needs seconds"; timeout=$2; shift 2 ;;
      --timeout=*) timeout=${1#*=}; shift ;;
      --install-docker) install_docker=1; shift ;;
      -h | --help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0" 2>/dev/null || say "See https://hive5.run/server.sh"; exit 0 ;;
      *) usage "unknown option $1" ;;
    esac
  done

  case $dir in
    /*) ;;
    *) usage "--dir expects an absolute path (got '$dir')" ;;
  esac
  dir=${dir%/}
  [ -n "$dir" ] || usage "--dir cannot be /"
  if [ -n "$url" ]; then
    url=${url%/}
    case $url in
      https://?* | http://?*) ;;
      *) usage "--url expects http(s)://host (got '$url')" ;;
    esac
    # the value goes into .env verbatim: nothing that compose would interpolate or split
    case $url in
      *[!A-Za-z0-9:/._~%+@-]*) usage "--url contains characters that do not belong in an address" ;;
    esac
  fi
  if [ -n "$port" ]; then
    case $port in
      '' | *[!0-9]*) usage "--port expects a number (got '$port')" ;;
    esac
    if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then usage "--port expects 1-65535 (got '$port')"; fi
  fi
  if [ -n "$bind" ]; then
    case $bind in
      *[!0-9A-Fa-f.:]*) usage "--bind expects an IP address such as 127.0.0.1 (got '$bind')" ;;
    esac
  fi
  if [ -n "$tag" ]; then
    case $tag in
      *[!A-Za-z0-9._-]*) usage "--tag expects an image tag such as latest or 0.1.0 (got '$tag')" ;;
    esac
  fi
  case $timeout in
    '' | *[!0-9]*) usage "--timeout expects seconds (got '$timeout')" ;;
  esac

  # --- Docker ---------------------------------------------------------------------------------
  docker_help() {
    say ""
    say "Install Docker Engine with the compose plugin first:"
    say "  https://docs.docker.com/engine/install/  (packages for Debian, Ubuntu, Fedora and others)"
    say "  or the convenience script: curl -fsSL https://get.docker.com | sudo sh"
    say "then run this installer again, or run it with --install-docker to install Docker from your"
    say "Linux distribution's packages."
  }
  # --install-docker (PLQ-583, D64): only on request, only from the distribution's own packages
  install_docker_packages() {
    if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
      say "Docker and the compose plugin are already installed"
      return 0
    fi
    [ "$(id -u)" = 0 ] || fail "--install-docker needs root: run this installer with sudo"
    if command -v apt-get >/dev/null 2>&1; then
      say "Installing Docker from the distribution's packages (apt-get)..."
      DEBIAN_FRONTEND=noninteractive apt-get update -q || fail "apt-get update failed; see the output above"
      # Compose v2 as a docker plugin: docker-compose-v2 (Ubuntu) or docker-compose 2.x (Debian 13+);
      # checked before installing anything, so a release without one is not left half done
      compose_pkg=''
      if ! docker compose version >/dev/null 2>&1; then
        if apt-cache show docker-compose-v2 >/dev/null 2>&1; then
          compose_pkg=docker-compose-v2
        elif apt-cache policy docker-compose 2>/dev/null | grep -q 'Candidate: 2\.'; then
          compose_pkg=docker-compose
        else
          fail "this release has no Docker Compose v2 package (Debian 12 and older): install Docker from Docker's repository instead, https://docs.docker.com/engine/install/ , then run this installer again without --install-docker"
        fi
      fi
      docker_pkg=''
      command -v docker >/dev/null 2>&1 || docker_pkg=docker.io
      # shellcheck disable=SC2086 # empty package names drop out on purpose
      DEBIAN_FRONTEND=noninteractive apt-get install -y -q $docker_pkg $compose_pkg || fail "apt-get install $docker_pkg $compose_pkg failed; see the output above"
    elif command -v dnf >/dev/null 2>&1; then
      say "Installing Docker from the distribution's packages (dnf)..."
      dnf install -y moby-engine docker-compose || fail "dnf install moby-engine docker-compose failed (RHEL and its clones do not package Docker; use Docker's repository)"
    elif command -v pacman >/dev/null 2>&1; then
      say "Installing Docker from the distribution's packages (pacman)..."
      pacman -S --needed --noconfirm docker docker-compose || fail "pacman -S docker docker-compose failed; see the output above"
    else
      printf 'hive5: --install-docker knows apt, dnf and pacman; none of them is on this machine.\n' >&2
      docker_help >&2
      exit 1
    fi
    if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
      systemctl enable --now docker >/dev/null 2>&1 || warn "could not start the Docker service (systemctl enable --now docker)"
    fi
    docker compose version >/dev/null 2>&1 || fail "Docker was installed but its compose plugin (Compose v2) is still missing; install it from Docker's repository, https://docs.docker.com/engine/install/"
  }
  if [ "$install_docker" = 1 ]; then install_docker_packages; fi
  if ! command -v docker >/dev/null 2>&1; then
    printf 'hive5: Docker is not installed.\n' >&2
    docker_help >&2
    exit 1
  fi
  if ! compose_version=$(docker compose version --short 2>/dev/null); then
    printf 'hive5: the docker compose plugin (Compose v2) is missing.\n' >&2
    say "  Debian / Ubuntu with Docker's repository: apt-get install docker-compose-plugin" >&2
    say "  Fedora / RHEL: dnf install docker-compose-plugin" >&2
    say "  or run this installer with --install-docker (distribution packages)" >&2
    docker_help >&2
    exit 1
  fi
  compose_version=${compose_version#v}
  compose_major=${compose_version%%.*}
  compose_rest=${compose_version#*.}
  compose_minor=${compose_rest%%.*}
  case "$compose_major$compose_minor" in
    '' | *[!0-9]*) warn "could not read the docker compose version ($compose_version); Hive5 needs 2.24 or newer" ;;
    *)
      if [ "$compose_major" -lt 2 ] || { [ "$compose_major" -eq 2 ] && [ "$compose_minor" -lt 24 ]; }; then
        fail "docker compose $compose_version is too old; Hive5 needs 2.24 or newer (update docker-compose-plugin)"
      fi
      ;;
  esac
  if ! docker info >/dev/null 2>&1; then
    if [ "$(id -u)" != 0 ]; then
      fail "cannot reach the Docker daemon as $(id -un). Run this installer with sudo, or add the user to the docker group (sudo usermod -aG docker $(id -un), then log in again)."
    fi
    fail "the Docker daemon is not running (try: systemctl start docker)"
  fi
  if command -v curl >/dev/null 2>&1; then
    fetch() { curl -fsSL --retry 3 -o "$2" "$1"; }
  elif command -v wget >/dev/null 2>&1; then
    fetch() { wget -q -O "$2" "$1"; }
  else
    fail "this installer needs curl or wget"
  fi

  # --- install directory and compose.yml -------------------------------------------------------
  if ! mkdir -p "$dir" 2>/dev/null || [ ! -w "$dir" ]; then
    fail "cannot write to $dir: run this installer with sudo, or choose another directory with --dir"
  fi
  compose_file=$dir/compose.yml
  env_file=$dir/.env
  tmp=$dir/.compose.yml.download
  trap 'rm -f "$tmp" "$env_file.new"' EXIT
  fetch "$base_url/compose.yml" "$tmp" || fail "could not download $base_url/compose.yml"
  grep -q 'ghcr.io/mateuszpalak/hive5-server' "$tmp" || fail "$base_url/compose.yml is not a Hive5 compose file"
  if [ -f "$compose_file" ]; then
    if cmp -s "$tmp" "$compose_file"; then
      rm -f "$tmp"
      say "compose.yml is up to date ($compose_file)"
    else
      cp "$compose_file" "$compose_file.bak"
      mv "$tmp" "$compose_file"
      say "Updated $compose_file (the previous one is compose.yml.bak)"
    fi
  else
    mv "$tmp" "$compose_file"
    say "Downloaded $compose_file"
  fi
  chmod 644 "$compose_file"

  # --- .env ------------------------------------------------------------------------------------
  random_hex() {
    if [ -r /dev/urandom ]; then
      od -An -N "$1" -tx1 /dev/urandom | tr -d ' \n'
    elif command -v openssl >/dev/null 2>&1; then
      openssl rand -hex "$1"
    else
      fail "no source of random bytes (/dev/urandom or openssl)"
    fi
  }
  # the value of KEY in .env (the last one wins, as in compose); never sources the file
  env_get() { sed -n "s/^$1=//p" "$env_file" | tail -n 1; }
  # replace KEY=... in .env or append it; secrets and every other line stay as they are
  env_set() {
    (
      umask 077
      awk -v k="$1" -v v="$2" '
        index($0, k "=") == 1 { if (!done) print k "=" v; done = 1; next }
        { print }
        END { if (!done) print k "=" v }
      ' "$env_file" >"$env_file.new"
    )
    mv "$env_file.new" "$env_file"
    chmod 600 "$env_file"
  }

  if [ -f "$env_file" ]; then
    say "Keeping the existing $env_file (secrets and data are not touched)"
    chmod 600 "$env_file"
    [ -n "$url" ] && env_set HIVE_PUBLIC_URL "$url"
    [ -n "$port" ] && env_set HIVE_PORT "$port"
    [ -n "$bind" ] && env_set HIVE_BIND "$bind"
    [ -n "$tag" ] && env_set HIVE_IMAGE_TAG "$tag"
    # a .env written by hand may lack the setup token; without one the server makes a new one on
    # every restart, so give it a stable one (it only matters while there is no admin yet)
    [ -n "$(env_get HIVE_SETUP_TOKEN)" ] || env_set HIVE_SETUP_TOKEN "hive_setup_$(random_hex 32)"
  else
    pg_password=$(random_hex 24)
    session_secret=$(random_hex 32)
    setup_token="hive_setup_$(random_hex 32)"
    if [ ${#pg_password} -ne 48 ] || [ ${#session_secret} -ne 64 ] || [ ${#setup_token} -ne 75 ]; then fail "could not generate random secrets"; fi
    (
      umask 077
      cat >"$env_file.new" <<EOF
# Hive5 server, written by https://hive5.run/server.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ).
# All options: https://github.com/mateuszpalak/hive5/blob/main/deploy/.env.example
# Keep this file private (chmod 600): it holds the database password and the session secret.

POSTGRES_PASSWORD=$pg_password
SESSION_SECRET=$session_secret

# where the server listens on this machine; HIVE_PUBLIC_URL is the address people open
HIVE_BIND=${bind:-127.0.0.1}
HIVE_PORT=${port:-3000}
HIVE_PUBLIC_URL=$url

HIVE_IMAGE_TAG=${tag:-latest}

# one-time token for creating the first admin in the Hive5 app (unused once an admin exists)
HIVE_SETUP_TOKEN=$setup_token
EOF
    )
    mv "$env_file.new" "$env_file"
    chmod 600 "$env_file"
    unset pg_password session_secret
    say "Wrote $env_file (random database password, session secret and setup token)"
  fi
  port=$(env_get HIVE_PORT)
  port=${port:-3000}
  bind=$(env_get HIVE_BIND)
  bind=${bind:-127.0.0.1}
  url=$(env_get HIVE_PUBLIC_URL)

  # --- start -----------------------------------------------------------------------------------
  dc() { docker compose -f "$compose_file" "$@"; }
  if [ "$pull" = 1 ]; then
    say "Pulling the images (this can take a few minutes the first time)..."
    dc pull || fail "docker compose pull failed (network, a tag that does not exist, or the registry refused access); see the output above"
  fi
  say "Starting Hive5..."
  dc up -d || fail "docker compose up failed; see the output above (is port $port on $bind already in use?)"

  say "Waiting for the server to become healthy (up to ${timeout}s)..."
  waited=0
  status=''
  while :; do
    cid=$(dc ps -q hive-server 2>/dev/null || true)
    status=''
    [ -n "$cid" ] && status=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || true)
    [ "$status" = healthy ] && break
    if [ "$waited" -ge "$timeout" ]; then
      printf 'hive5: the server is not healthy after %ss (status: %s). Recent logs:\n' "$timeout" "${status:-not running}" >&2
      dc logs --tail 40 hive-server >&2 || true
      fail "check: docker compose -f $compose_file logs hive-server"
    fi
    sleep 5
    waited=$((waited + 5))
  done

  # asked inside the container, so it works whatever address the port is published on
  needs_setup=$(dc exec -T hive-server node -e "fetch('http://127.0.0.1:3560/api/setup').then(r=>r.json()).then(j=>console.log(j.needsSetup===true?'yes':'no')).catch(()=>console.log('unknown'))" 2>/dev/null || true)

  # --- setup link (PLQ-583, D64) ----------------------------------------------------------------
  # The one-time setup token goes into the #fragment of the link: browsers and the desktop app
  # never send a fragment to the server or a proxy, and the app removes it from the address bar
  # and history as soon as it has read it. The token is only ever passed to shell builtins
  # (printf), never in the argv of another program. The bare token stays as a fallback line.
  url_encode() {
    printf '%s' "$1" | sed -e 's/%/%25/g' -e 's/+/%2B/g' -e 's/:/%3A/g' -e 's#/#%2F#g' -e 's/@/%40/g' -e 's/~/%7E/g'
  }
  print_setup_links() {
    setup_token=$(env_get HIVE_SETUP_TOKEN)
    printf '  setup link:   %s/#setup=%s\n' "$1" "$setup_token"
    printf '  desktop app:  hive5://setup?server=%s#token=%s\n' "$(url_encode "$1")" "$setup_token"
    printf '  setup token:  %s   (if a link does not open: paste it in the app)\n' "$setup_token"
    unset setup_token
    say ""
    say "Next steps:"
    say "  1. Make the server reachable from your computer (below)."
    say "  2. Open the setup link in a browser, or the desktop app link in the Hive5 app. Either"
    say "     opens the form for the first admin with the token already filled in."
    say "  3. Create the first admin account."
    say "  The token works once, only until the first admin exists. It is also in $env_file."
    say "  Keep the links private: whoever opens one first can create the admin account."
  }

  # --- summary ---------------------------------------------------------------------------------
  case $bind in
    0.0.0.0 | ::) local_url="http://<this-server-address>:$port" ;;
    *:*) local_url="http://[$bind]:$port" ;;
    *) local_url="http://$bind:$port" ;;
  esac
  server_url=${url:-$local_url}

  say ""
  say "Hive5 is running in $dir"
  say "  listening on: $local_url"
  say "  server URL:   $server_url"
  if [ "$needs_setup" = yes ]; then
    print_setup_links "$server_url"
  elif [ "$needs_setup" = no ]; then
    say "  The first admin already exists: sign in from the Hive5 app with the server URL."
  else
    warn "could not ask the server whether it still needs its first admin; the setup token is HIVE_SETUP_TOKEN in $env_file"
  fi

  say ""
  case $bind in
    127.0.0.1 | ::1 | localhost)
      say "Reaching it: the port is open only on this machine ($bind:$port). Either"
      say "  - Tailscale: install it here and run: tailscale serve --bg $port"
      say "    (the https://<machine>.<tailnet>.ts.net address it shows is the server URL), or"
      say "  - an HTTPS reverse proxy on this machine (Caddy, nginx) in front of 127.0.0.1:$port,"
      say "    see https://github.com/mateuszpalak/hive5/blob/main/docs/SELF-HOSTING.md#on-a-server-vps"
      say "  Then run this installer again with --url https://<that address> so links and the Google"
      say "  login redirect use it."
      ;;
    0.0.0.0 | ::)
      warn "the server listens on every interface ($bind:$port) over plain HTTP. Anyone who can reach this port can see the login page and, until the first admin exists, try the setup token. Use it only behind a firewall or on a private network, and prefer --bind 127.0.0.1 with an HTTPS proxy or Tailscale."
      ;;
    *)
      say "Reaching it: the port is published on $bind:$port only. Prefer HTTPS (a reverse proxy or"
      say "tailscale serve) for anything beyond a private network."
      ;;
  esac
  case $server_url in
    http://localhost* | http://127.0.0.1* | https://*) ;;
    *) warn "the server URL is not https://; set --url https://... once a proxy or Tailscale is in front of it" ;;
  esac

  say ""
  say "Manage it:"
  say "  logs:     docker compose -f $compose_file logs -f hive-server"
  say "  upgrade:  run this installer again (keeps .env and data), or docker compose -f $compose_file pull && docker compose -f $compose_file up -d"
  say "  stop:     docker compose -f $compose_file down   (keeps the data; 'down -v' deletes it)"
}

main "$@"
