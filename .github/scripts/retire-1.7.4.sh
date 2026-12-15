#!/bin/sh
set -eu

registry=https://registry.npmjs.org
alias_name=staged-1.7.4-2026.12.14.1
[ "$GITHUB_ACTOR" = ririnto ]
if [ "$GITHUB_REPOSITORY" != ririnto/tlaplus-plugin ] || [ "$GITHUB_EVENT_NAME" != workflow_dispatch ] ||
  [ "$GITHUB_REF" != refs/heads/main ] || [ "$DEFAULT_BRANCH" != main ] || [ "$GITHUB_RUN_ATTEMPT" != 1 ] ||
  [ "$RELEASE_TAG" != 2026.12.15-1 ] || [ "$RUN_ID" != 49592775626 ] ||
  [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] || [ -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ] ||
  [ -n "${NPM_TOKEN:-}${NODE_AUTH_TOKEN:-}" ]; then
  echo "Expected the one-time main dispatch with OIDC" >&2
  exit 1
fi
cli=$(npm --version)
if [ "$cli" != 11.21.3 ]; then
  echo "Expected npm 11.21.3" >&2
  exit 1
fi

dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
printf '%s\n' "$MANIFEST" >"$dir/manifest"
jq -er --arg tag "$RELEASE_TAG" '
  select(.version == "1.8.0-2026.12.15.1" and .gitTag == $tag
    and .commit == "2ba8bb9e7391cf70795340ec5d5cbb2ac70bf8a5"
    and (.packages | length) == 8) | .packages[].name
' "$dir/manifest" >"$dir/names"
bash scripts/check-release-tag.sh <"$dir/manifest"
bash scripts/npm-registry.sh check "$RUN_ID" <"$dir/manifest"

snapshot() {
  path="@tlaplus-mcp%2f${1#*/}"
  curl -q -fsS --max-time 15 -H 'Cache-Control: no-cache' -w '\n%{http_code}' "$registry/-/package/$path/dist-tags" >"$dir/tags"
  curl -q -fsS --max-time 15 -H 'Cache-Control: no-cache' -w '\n%{http_code}' "$registry/$path" >"$dir/package"
  jq -cesS --slurpfile tags "$dir/tags" --slurpfile release "$dir/manifest" --arg phase "${2:-strict}" --arg name "$1" --arg alias "$alias_name" '
    "1.7.4-2026.12.14.1" as $old | $release[0].version as $new
    | ($release[0].packages[] | select(.name == $name)) as $pkg
    | select(length == 2 and .[1] == 200 and ($tags | length) == 2 and $tags[1] == 200)
    | .[0] | ."dist-tags" as $map
    | ($tags[0] | del(._etag)) as $canonical
    | select(.name == $name and ($map == $canonical or ($phase == "readback" and
        ($map | del(.[$alias])) == ($canonical | del(.[$alias])) and
        (($canonical | has($alias) | not) or $canonical[$alias] == $old)))
        and $map.latest == $new and $map["tlaplus-1.8.0"] == $new and $map["tlaplus-1.7.4"] == $old
        and (($map | has($alias) | not) or $map[$alias] == $old)
        and .versions[$old].name == $name and .versions[$old].version == $old
        and .versions[$new].name == $name and .versions[$new].version == $new
        and .versions[$new].dist.integrity == $pkg.integrity and .versions[$new].dist.shasum == $pkg.shasum)
    | {tags:$map, canonical:$canonical, versions:.versions}
  ' "$dir/package"
}

while IFS= read -r name; do
  snapshot "$name" >"$dir/${name#*/}"
  jq -ec '.versions["1.7.4-2026.12.14.1"] | {name, integrity:.dist.integrity, shasum:.dist.shasum}' "$dir/${name#*/}" >>"$dir/old"
done <"$dir/names"
jq -cs 'sort_by(.name)' "$dir/old" >"$dir/verified"
printf '%s  %s\n' 64d730d4fcd2fb622da0a39f7c86d7f61781222a949a6f609d4b570f8d4eb9c7 "$dir/verified" | sha256sum -c

while IFS= read -r name; do
  before="$dir/${name#*/}"
  jq -ceS --arg alias "$alias_name" 'del(.tags[$alias], .canonical[$alias])' "$before" >"$dir/after"
  present=$(jq -r --arg alias "$alias_name" '.tags | has($alias)' "$before")
  if [ "$present" = false ]; then
    continue
  fi
  tip=$(git ls-remote --exit-code https://github.com/ririnto/tlaplus-plugin.git refs/heads/main)
  if [ "${tip%%[[:space:]]*}" != "$GITHUB_SHA" ]; then
    echo "Cleanup revision is no longer current" >&2
    exit 1
  fi
  snapshot "$name" >"$dir/current"
  cmp "$before" "$dir/current"
  if receipt=$(npm dist-tag rm "$name" "$alias_name" --registry "$registry" --fetch-retries=0); then
    result=0
  else
    result=$?
  fi
  for delay in 0 1 2 4 8 15 30 60 60 60 60; do
    if [ "$delay" -gt 0 ]; then
      echo "Waiting ${delay}s for $name readback" >&2
      sleep "$delay"
    fi
    snapshot "$name" readback >"$dir/current"
    jq -ceS --arg alias "$alias_name" 'del(.tags[$alias], .canonical[$alias])' "$dir/current" >"$dir/remaining"
    cmp "$dir/after" "$dir/remaining"
    if cmp -s "$dir/after" "$dir/current" || [ "$result" -ne 0 ]; then
      break
    fi
  done
  if ! cmp "$dir/after" "$dir/current"; then
    echo "Unexpected state for $name after removal. Stop and reconcile." >&2
    exit 1
  fi
  if [ "$result" -ne 0 ]; then
    echo "$name removal observed after npm failure. Stop and reconcile." >&2
    exit "$result"
  fi
  if [ "$receipt" != "-$alias_name: $name@1.7.4-2026.12.14.1" ]; then
    echo "Unexpected npm receipt for $name. Stop and reconcile." >&2
    exit 1
  fi
  echo "$receipt"
  mv "$dir/after" "$before"
done <"$dir/names"

while IFS= read -r name; do
  snapshot "$name" >"$dir/current"
  cmp "$dir/${name#*/}" "$dir/current"
done <"$dir/names"
