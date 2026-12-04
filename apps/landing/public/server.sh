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
#   --no-host-runner do not set up the runner on this host (see below)
#   --host-runner    set up the host runner on an existing install too (a new host secret)
#   --compose-file FILE  use this Hive5 compose file instead of downloading compose.yml (the
#                    desktop app sends the one it was built with over SSH, PLQ-588)
#
# Host runner (PLQ-590, D64): on a new install (as root) the installer also installs the Hive5
# runner on this host, outside Docker (https://hive5.run/runner.sh: user hive5, a hardened systemd
# unit, sandboxed sessions, never root), unpaired. Its host secret is generated here, kept only in
# the runner's state (0600) and never printed; the server's .env gets only its SHA-256. The runner
# waits until the server's first admin clicks "Run my agents on this host" in Hive5, then it is
# that admin's own device. Until then it has no device and gets no runs; the admin can also remove
# it there.
#
# Setup token of a server that is already installed (PLQ-585, used by the desktop app over SSH):
#   sh server.sh --print-setup-token [--dir DIR]
#   prints only the one-time setup token on stdout, and only while the server still waits for its
#   first admin. It finds the running Hive5 server container (any docker compose install: this
#   installer's /opt/hive5 or a repository checkout); --dir picks one when there are several.
#   Exit codes: 0 printed, 2 usage, 3 no Hive5 server here, 4 the first admin already exists,
#   5 no setup token found, 6 several servers (pass --dir), 7 the server is not running or not
#   answering, 1 other errors.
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

# --print-setup-token (PLQ-585): the setup token of the Hive5 server running on this machine, read
# the way the server itself gets it: HIVE_SETUP_TOKEN in the container's environment, else in its
# secrets file (the mounted .env, HIVE_SECRETS_FILE), else the last one the server logged (it makes
# a new one on every start when none is configured). Nothing but the token goes to stdout.
print_setup_token() {
  pst_dir=''
  pst_err() { printf 'hive5: %s\n' "$2" >&2; exit "$1"; }
  while [ $# -gt 0 ]; do
    case $1 in
      --print-setup-token) shift ;;
      --dir) [ $# -ge 2 ] || pst_err 2 "--dir needs a directory"; pst_dir=$2; shift 2 ;;
      --dir=*) pst_dir=${1#*=}; shift ;;
      *) pst_err 2 "--print-setup-token takes only --dir (got $1)" ;;
    esac
  done
  if [ -n "$pst_dir" ]; then
    case $pst_dir in
      /*) ;;
      *) pst_err 2 "--dir expects an absolute path (got '$pst_dir')" ;;
    esac
    case $pst_dir in
      *[!A-Za-z0-9/._+@-]*) pst_err 2 "--dir contains characters that do not belong in a directory name" ;;
    esac
    [ "$pst_dir" = / ] || pst_dir=${pst_dir%/}
  fi
  command -v docker >/dev/null 2>&1 || pst_err 3 "Docker is not installed, so no Hive5 server runs here"
  docker info >/dev/null 2>&1 || pst_err 1 "cannot reach the Docker daemon as $(id -un) (run with sudo, or as a user in the docker group)"

  # every running hive-server of a docker compose project (server.sh and the repository's compose
  # file both name the service hive-server); with --dir only the project in that directory
  if [ -n "$pst_dir" ]; then
    pst_ids=$(docker ps -q --filter label=com.docker.compose.service=hive-server --filter "label=com.docker.compose.project.working_dir=$pst_dir")
  else
    pst_ids=$(docker ps -q --filter label=com.docker.compose.service=hive-server)
  fi
  pst_count=$(printf '%s\n' "$pst_ids" | grep -c . || true)
  if [ "$pst_count" -eq 0 ]; then
    pst_where=${pst_dir:-/opt/hive5}
    if [ -f "$pst_where/compose.yml" ] || [ -f "$pst_where/docker-compose.yml" ] || [ -f "$pst_where/.env" ]; then
      pst_err 7 "the Hive5 server in $pst_where is not running (start it: docker compose up -d in $pst_where)"
    fi
    if [ -n "$pst_dir" ]; then pst_err 3 "no running Hive5 server was installed from $pst_dir"; fi
    pst_err 3 "no running Hive5 server found on this machine"
  fi
  if [ "$pst_count" -gt 1 ]; then
    printf 'hive5: several Hive5 servers run on this machine; pass --dir with one of:\n' >&2
    for pst_id in $pst_ids; do
      printf '  %s\n' "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$pst_id" 2>/dev/null)" >&2
    done
    exit 6
  fi
  pst_id=$pst_ids

  # only while the server has no users yet (asked inside the container, on its own port)
  pst_needs=$(docker exec "$pst_id" node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3560)+'/api/setup').then(r=>r.json()).then(j=>console.log(j.needsSetup===true?'yes':'no')).catch(()=>console.log('unknown'))" 2>/dev/null || true)
  case $pst_needs in
    yes) ;;
    no) pst_err 4 "this Hive5 server already has its first admin: the setup token is not needed (and no longer works)" ;;
    *) pst_err 7 "the Hive5 server is not answering yet; wait until it is healthy and try again" ;;
  esac

  pst_token=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$pst_id" | sed -n 's/^HIVE_SETUP_TOKEN=//p' | tail -n 1)
  if [ -z "$pst_token" ]; then
    # shellcheck disable=SC2016 # expanded inside the container
    pst_token=$(docker exec "$pst_id" sh -c 'f=${HIVE_SECRETS_FILE:-}; if [ -n "$f" ] && [ -r "$f" ]; then sed -n "s/^HIVE_SETUP_TOKEN=//p" "$f" | tail -n 1; fi' 2>/dev/null || true)
  fi
  if [ -z "$pst_token" ]; then
    pst_token=$(docker logs "$pst_id" 2>&1 | grep -o 'hive_setup_[A-Za-z0-9_-]*' | tail -n 1 || true)
  fi
  case $pst_token in
    hive_setup_*) ;;
    *) pst_err 5 "no setup token found: neither HIVE_SETUP_TOKEN nor the server log has one (restart the server to log a new one)" ;;
  esac
  pst_rest=${pst_token#hive_setup_}
  case $pst_rest in
    *[!A-Za-z0-9_-]*) pst_err 5 "the setup token found does not look like hive_setup_ followed by letters and digits" ;;
  esac
  if [ ${#pst_rest} -lt 22 ] || [ ${#pst_rest} -gt 189 ]; then pst_err 5 "the setup token found has an unexpected length"; fi
  printf '%s\n' "$pst_token"
}

main() {
  for arg in "$@"; do
    if [ "$arg" = --print-setup-token ]; then
      print_setup_token "$@"
      exit 0
    fi
  done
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
  host_runner=auto
  compose_src=''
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
      --no-host-runner) host_runner=0; shift ;;
      --host-runner) host_runner=1; shift ;;
      --compose-file) [ $# -ge 2 ] || usage "--compose-file needs a file"; compose_src=$2; shift 2 ;;
      --compose-file=*) compose_src=${1#*=}; shift ;;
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
  elif [ -z "$compose_src" ]; then
    fail "this installer needs curl or wget"
  fi
  # --compose-file (PLQ-588): a compose file that came with the installer instead of a download
  get_compose() {
    if [ -n "$compose_src" ]; then
      if [ ! -f "$compose_src" ] || [ ! -r "$compose_src" ]; then fail "--compose-file $compose_src is not a readable file"; fi
      cp "$compose_src" "$1" || fail "could not copy $compose_src"
      return 0
    fi
    fetch "$base_url/compose.yml" "$1" || fail "could not download $base_url/compose.yml"
  }

  # --- install directory and compose.yml -------------------------------------------------------
  if ! mkdir -p "$dir" 2>/dev/null || [ ! -w "$dir" ]; then
    fail "cannot write to $dir: run this installer with sudo, or choose another directory with --dir"
  fi
  compose_file=$dir/compose.yml
  env_file=$dir/.env
  tmp=$dir/.compose.yml.download
  trap 'rm -f "$tmp" "$env_file.new" "$dir/.runner.sh.download"' EXIT
  get_compose "$tmp"
  grep -q 'ghcr.io/mateuszpalak/hive5-server' "$tmp" || fail "${compose_src:-$base_url/compose.yml} is not a Hive5 compose file"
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

  fresh_env=0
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
    fresh_env=1
    say "Wrote $env_file (random database password, session secret and setup token)"
  fi
  port=$(env_get HIVE_PORT)
  port=${port:-3000}
  bind=$(env_get HIVE_BIND)
  bind=${bind:-127.0.0.1}
  url=$(env_get HIVE_PUBLIC_URL)

  # --- host runner (PLQ-590, D64 2b) ------------------------------------------------------------
  # A new install also gets a runner on this host, unpaired, which the first admin claims with one
  # click. The host secret is generated here, piped to runner.sh (stdin, never an argv), kept only
  # in the runner's state (0600) and never printed; .env gets only its SHA-256. A failure here is
  # a warning: the server works without it, and "Run agents on this server's host" in Hive5 offers
  # the other ways. Before `compose up`, so the server starts with the hash.
  setup_host_runner() {
    if [ "$host_runner" = 0 ]; then return 0; fi
    if [ "$host_runner" = auto ] && [ "$fresh_env" = 0 ]; then return 0; fi
    if [ "$(id -u)" != 0 ] || [ "$(uname -s)" != Linux ]; then
      warn "the runner on this host needs root on Linux: skipped (run this installer with sudo and --host-runner to add it)"
      return 0
    fi
    if [ -s /var/lib/hive5/core/runner.token ]; then
      say "A Hive5 runner is already paired on this host: the host runner is left as it is"
      return 0
    fi
    command -v curl >/dev/null 2>&1 || { warn "the runner on this host needs curl: skipped (install curl, then run again with --host-runner)"; return 0; }
    command -v sha256sum >/dev/null 2>&1 || { warn "the runner on this host needs sha256sum: skipped"; return 0; }
    hr_script=$dir/.runner.sh.download
    if ! fetch "$base_url/runner.sh" "$hr_script" || ! grep -q 'Hive5 runner installer' "$hr_script"; then
      rm -f "$hr_script"
      warn "could not download $base_url/runner.sh: no runner on this host (run this installer again with --host-runner later)"
      return 0
    fi
    case $bind in
      0.0.0.0 | ::) hr_server="http://127.0.0.1:$port" ;;
      *:*) hr_server="http://[$bind]:$port" ;;
      *) hr_server="http://$bind:$port" ;;
    esac
    hr_secret="hive_host_$(random_hex 32)"
    [ ${#hr_secret} -eq 74 ] || fail "could not generate the host secret"
    hr_hash=$(printf '%s' "$hr_secret" | sha256sum | cut -c1-64)
    say "Setting up the Hive5 runner on this host (unpaired; the first admin claims it in Hive5) ..."
    hr_status=0
    printf '%s\n' "$hr_secret" | sh "$hr_script" --server "$hr_server" --host-secret-stdin --install-deps || hr_status=$?
    unset hr_secret
    rm -f "$hr_script"
    if [ "$hr_status" != 0 ]; then
      warn "the runner on this host was not set up (runner.sh exit $hr_status; see above). Hive5 works without it; run this installer again with --host-runner, or use \"Run agents on this server's host\" in Hive5"
      return 0
    fi
    env_set HIVE_HOST_RUNNER_SECRET_HASH "$hr_hash"
    host_runner_ready=1
  }
  host_runner_ready=0
  setup_host_runner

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
    if [ "$host_runner_ready" = 1 ]; then
      say "  4. Click \"Run my agents on this host\" on the first screen: the runner on this host becomes"
      say "     your own device. Or remove it there; until one of the two it gets no runs."
    fi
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
  if [ "$host_runner_ready" = 1 ]; then
    say "  host runner:  installed, waiting for the first admin to claim it (systemctl status hive5-runner)"
  fi
  if [ "$needs_setup" = yes ]; then
    print_setup_links "$server_url"
  elif [ "$needs_setup" = no ]; then
    say "  The first admin already exists: sign in from the Hive5 app with the server URL."
    if [ "$host_runner_ready" = 1 ]; then
      say "  The first admin claims the runner on this host with \"Run my agents on this host\" (Dashboard)."
    fi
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
