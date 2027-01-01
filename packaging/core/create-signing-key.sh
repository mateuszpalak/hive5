#!/usr/bin/env bash
print_help() {
  cat <<'HELP'
Creates the key that signs hive5-core releases (PLQ-995) and puts its public half into
apps/landing/public/runner.sh. Run it once, on the maintainer's own computer.

  packaging/core/create-signing-key.sh

The private key stays in ~/.hive5-release/core-signing-key.pem (HIVE5_CORE_SIGNING_KEY changes the
path), protected with a password that openssl asks for. Keep a copy of the file and the password
outside this computer: without them no runner accepts another update. Never commit it and never
store it on GitHub.
HELP
}
set -euo pipefail

case "${1:-}" in
  '') ;;
  -h | --help) print_help; exit 0 ;;
  *) echo "error: unknown argument $1" >&2; exit 2 ;;
esac

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
installer=$repo/apps/landing/public/runner.sh
key=${HIVE5_CORE_SIGNING_KEY:-$HOME/.hive5-release/core-signing-key.pem}

if [[ -e "$key" ]]; then
  echo "[key] using the existing $key"
else
  mkdir -p "$(dirname "$key")"
  chmod 0700 "$(dirname "$key")"
  (umask 077 && openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -aes-256-cbc -out "$key.new")
  mv "$key.new" "$key"
  echo "[key] created $key"
fi
public=$(openssl pkey -in "$key" -pubout)
[[ "$public" == "-----BEGIN PUBLIC KEY-----"* ]] || { echo "error: could not read the public key" >&2; exit 1; }
PUBLIC_KEY=$public perl -0pi -e 's/^  signing_key=\x27[^\x27]*\x27$/  signing_key=\x27$ENV{PUBLIC_KEY}\x27/m' "$installer"
grep -qF "$(sed -n 2p <<<"$public")" "$installer" || { echo "error: could not write the public key into $installer" >&2; exit 1; }
echo "[key] the public key is in apps/landing/public/runner.sh; commit that file"
