#!/usr/bin/env bash

gh_repo=${HIVE5_GITHUB_REPO:-mateuszpalak/hive5}

gh_require() {
  command -v gh >/dev/null 2>&1 || { echo "error: publishing needs the GitHub CLI (gh)" >&2; return 1; }
  gh auth status >/dev/null 2>&1 || { echo "error: gh is not logged in (gh auth login, or GH_TOKEN with contents: write)" >&2; return 1; }
}

gh_release_ensure() {
  local tag=$1 target=$2 title=$3 notes=$4 kind=$5
  gh release view "$tag" --repo "$gh_repo" >/dev/null 2>&1 && return 0
  local flags=(--latest=false)
  [[ $kind == pointer ]] && flags=(--prerelease --latest=false)
  echo "[github] create release $gh_repo $tag"
  gh release create "$tag" --repo "$gh_repo" --target "$target" --title "$title" --notes "$notes" "${flags[@]}"
}

gh_release_upload() {
  local tag=$1
  shift
  echo "[github] upload to $tag: $(for f in "$@"; do basename "$f"; done | tr '\n' ' ')"
  gh release upload "$tag" --repo "$gh_repo" --clobber "$@"
}
