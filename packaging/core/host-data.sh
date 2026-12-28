#!/usr/bin/env bash

own_mac_dirs_after_users='/Volumes|/private/tmp|/private/var/tmp|/private/var/folders'

host_data() {
  local file=$1 user host dir
  shift
  user=$(id -un)
  host=$(hostname -s 2>/dev/null || hostname)
  local build_dirs=()
  for dir in "${HOME:-}" "$@"; do
    [[ -z "$dir" || "$dir" == / ]] || build_dirs+=(-e "$dir")
  done
  if [[ ${#build_dirs[@]} -gt 0 ]]; then
    strings -a "$file" | grep -F -i "${build_dirs[@]}" || true
  fi
  strings -a "$file" | sed -E "s#/Users($own_mac_dirs_after_users)#\1#g" |
    grep -E -i -e '/home/' -e '/Users/' -e "(^|[^a-z])$user([^a-z]|$)" -e 'ts\.net' -e "(^|[^a-z])$host([^a-z]|$)" || true
}
