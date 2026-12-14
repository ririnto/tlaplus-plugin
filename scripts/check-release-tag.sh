#!/usr/bin/env bash
set -euo pipefail

manifest=$(jq -ec .)
git_tag=$(jq -er .gitTag <<<"$manifest")
commit=$(jq -er .commit <<<"$manifest")
ref="refs/tags/$git_tag"
remote_refs=$(git ls-remote --exit-code "https://github.com/ririnto/tlaplus-plugin.git" "$ref" "$ref^{}")
remote_commit=
while read -r oid name; do
  case "$name" in
  "$ref") remote_commit=$oid ;;
  "$ref^{}")
    remote_commit=$oid
    break
    ;;
  esac
done <<<"$remote_refs"
if [ "$remote_commit" != "$commit" ]; then
  echo "Remote tag $git_tag does not resolve to $commit" >&2
  exit 1
fi
