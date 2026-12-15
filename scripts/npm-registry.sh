#!/usr/bin/env bash
set -euo pipefail

mode=$1
run_id=${2:-}
manifest=$(jq -ces --slurpfile matrix .github/package-matrix.json --slurpfile project package.json '
  select(length == 1) | .[0]
  | $project[0].name as $main
  | select((.packages | map(.name)) == (($matrix[0].include | map($main + "-" + .platform) | sort) + [$main])
      and .toolsTag == "tlaplus-\(.version | split("-")[0])"
      and (.commit | test("^[0-9a-f]{40}$")))
')
version=$(jq -er .version <<<"$manifest")
tools_tag=$(jq -er .toolsTag <<<"$manifest")
packages=$(jq -ec '.packages[]' <<<"$manifest")
registry=https://registry.npmjs.org

if [ "$mode" != check ] && [[ ! $run_id =~ ^[1-9][0-9]*$ ]]; then
  echo "Expected the original tag push run ID" >&2
  exit 1
fi
if [ "$mode" != check ] && [ "$mode" != verify ]; then
  if [ "$GITHUB_REPOSITORY" != ririnto/tlaplus-plugin ] ||
    [ -z "$ACTIONS_ID_TOKEN_REQUEST_URL" ] || [ -z "$ACTIONS_ID_TOKEN_REQUEST_TOKEN" ] ||
    [ -n "${NODE_AUTH_TOKEN:-}${NPM_TOKEN:-}" ]; then
    echo "Expected GitHub Actions OIDC without a stored npm token" >&2
    exit 1
  fi
  case "$mode:$GITHUB_EVENT_NAME" in
  publish:push)
    if [ "$GITHUB_RUN_ID" != "$run_id" ] || ! jq -e --arg sha "$GITHUB_SHA" --arg ref "$GITHUB_REF" \
      '.commit == $sha and "refs/tags/\(.gitTag)" == $ref' <<<"$manifest"; then
      echo "Expected the current tag push" >&2
      exit 1
    fi
    ;;
  promote:workflow_dispatch)
    if [ "$GITHUB_REF" != "refs/heads/$DEFAULT_BRANCH" ] ||
      ! jq -e --arg tag "$RELEASE_TAG" '.gitTag == $tag' <<<"$manifest"; then
      echo "Expected a default-branch promotion of the verified tag" >&2
      exit 1
    fi
    ;;
  *)
    echo "Unexpected npm release operation" >&2
    exit 1
    ;;
  esac
  if ! npm --version | grep -Fx 11.21.3; then
    echo "Expected npm 11.21.3 for trusted publishing and dist-tags" >&2
    exit 1
  fi
fi

read_registry() {
  set -e
  local name delay canonical state response check_attestations=false
  if [ "$1" = --audit ]; then
    check_attestations=true
    shift
  fi
  local get=(curl -q --silent --show-error --max-time 15 -H 'Cache-Control: no-cache' --write-out '\n%{http_code}')
  name=$(jq -er '.name | sub("/"; "%2f")' <<<"$1")
  for delay in 0 1 2 4 8 15 30 60 60 60 60; do
    if ((delay)); then
      echo "Waiting ${delay}s for $name ${4:-attestations} on npm" >&2
      sleep "$delay"
    fi
    canonical=$("${get[@]}" "$registry/-/package/$name/dist-tags" |
      jq -ecs 'select(length == 2 and .[1] == 200 and (.[0] | type) == "object") | .[0] | del(._etag)')
    state=$("${get[@]}" "$registry/$name" |
      jq -ersc --argjson manifest "$manifest" --argjson pkg "$1" --arg requirements "$2" \
        --argjson canonical "$canonical" --argjson before "${3:-null}" --arg changed "${4:-}" -f scripts/npm-dist-tags.jq)
    if [ "$state" = pending ]; then
      continue
    fi
    # A stale package listing alone cannot authorize a publish.
    if [ "$state" = missing ] && ! "${get[@]}" "$registry/$name/$version" |
      jq -s --arg version "$version" '
        if . == ["version not found: \($version)", 404] then empty else error("Unexpected version response") end
      '; then
      echo "Cannot confirm that $name@$version is unpublished" >&2
      exit 1
    fi
    if [ "$check_attestations" = true ]; then
      if [ "$state" = missing ]; then
        echo missing
        return
      fi
      response=$("${get[@]}" "$state")
      if [ "${response##*$'\n'}" = 404 ]; then
        continue
      fi
      if ! jq -s '
        length == 2 and .[1] == 200 and
        (.[0].attestations | type == "array" and
          all(.[] | .predicateType, .bundle.dsseEnvelope.payload; type == "string" and length > 0) and
          (map(select(.predicateType == "https://slsa.dev/provenance/v1")) | length == 1))
        | if . then empty else error("Expected HTTP 200 and one provenance bundle") end
      ' <<<"$response"; then
        echo "Invalid attestations for $name@$version" >&2
        exit 1
      fi
    fi
    printf '%s\n' "$canonical"
    return
  done
  echo "Timed out confirming $name@$version under ${4:-attestations}. Reconcile npm before retrying." >&2
  exit 1
}

verify_packages() (
  local audit pkg name sha512 state signer certificate
  audit=$(mktemp -d)
  trap 'rm -rf -- "$audit"' EXIT
  while IFS= read -r pkg; do
    state=$(read_registry --audit "$pkg" "$1")
    if [ "$state" = missing ]; then
      continue
    fi
    name=$(jq -er .name <<<"$pkg")
    curl --fail --silent --show-error --retry 2 --max-time 90 \
      "$registry/$name/-/${name#*/}-$version.tgz" --output "$audit/package.tgz"
    sha512=$(jq -er '.integrity | ltrimstr("sha512-")' <<<"$pkg" | openssl base64 -d -A | od -An -v -tx1 | tr -d ' \n')
    if ! openssl dgst -sha512 -r "$audit/package.tgz" | cut -d ' ' -f 1 | grep -Fxq "$sha512"; then
      echo "Registry tarball digest mismatch for $name@$version" >&2
      exit 1
    fi
    # Audit the exact package manifests without installing or running platform code.
    mkdir -p "$audit/node_modules/$name"
    tar -xOf "$audit/package.tgz" package/package.json >"$audit/node_modules/$name/package.json"
    jq -cn --arg name "$name" --arg sha512 "$sha512" '{name:$name, sha512:$sha512}' >>"$audit/packages"
  done <<<"${2:-$packages}"
  if [ -s "$audit/packages" ]; then
    jq -s --arg version "$version" '{dependencies: (map({key:.name, value:$version}) | from_entries)}' \
      "$audit/packages" >"$audit/package.json"
    signer=$(jq -er '"URI:https://github.com/ririnto/tlaplus-plugin/.github/workflows/publish.yaml@refs/tags/\(.gitTag)"' <<<"$manifest")
    (cd "$audit" && npm audit signatures --json --include-attestations --registry "$registry") |
      jq -ers --slurpfile expected "$audit/packages" --argjson manifest "$manifest" \
        --arg runId "$run_id" -f scripts/npm-provenance.jq |
      while IFS=$'\t' read -r name certificate; do
        if ! printf '%s' "$certificate" | openssl base64 -d -A | openssl x509 -inform DER -noout -ext subjectAltName |
          sed 's/^[[:space:]]*//' | grep -Fxq "$signer"; then
          echo "Unexpected provenance signer for $name" >&2
          exit 1
        fi
        echo "Verified $name@$version"
      done
  fi
)

publish_missing() {
  local pkg state current tarball
  bash scripts/check-release-tag.sh <<<"$manifest"
  while IFS= read -r pkg; do
    state=$(read_registry "$pkg" publish)
    current=$(jq -r --arg tag "$tools_tag" '.[$tag]' <<<"$state")
    if [ "$current" != "$version" ]; then
      tarball=$(jq -er .tarball <<<"$pkg")
      (
        cd "$2"
        npm publish "./$tarball" --access public --tag "$tools_tag" --registry "$registry" \
          --provenance --ignore-scripts --fetch-retries=0
      )
      read_registry "$pkg" current "$state" "$tools_tag"
    fi
  done <<<"$1"
}

if [ "$mode" = check ]; then
  verify_packages exact
  exit
fi
if [ "$mode" = publish ]; then
  children=$(jq -ec '.packages[:-1][]' <<<"$manifest")
  parent=$(jq -ec '.packages[-1]' <<<"$manifest")
  verify_packages publish
  publish_missing "$children" "$3"
  verify_packages current "$children"
  publish_missing "$parent" "$3"
fi

verify_packages current
if [ "$mode" = verify ]; then
  exit
fi
bash scripts/check-release-tag.sh <<<"$manifest"
while IFS= read -r pkg; do
  name=$(jq -er .name <<<"$pkg")
  tags=$(read_registry "$pkg" current)
  current=$(jq -er .latest <<<"$tags")
  if [ "$current" != "$version" ]; then
    npm dist-tag add "$name@$version" latest --registry "$registry" --fetch-retries=0
    read_registry "$pkg" current "$tags" latest
  fi
done <<<"$packages"
