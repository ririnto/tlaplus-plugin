#!/usr/bin/env bash
set -euo pipefail

mode=$1
run_id=${2:-}
manifest=$(jq -ces --slurpfile matrix .github/package-matrix.json --slurpfile project package.json '
  select(length == 1) | .[0]
  | $project[0].name as $main
  | select((.packages | map(.name)) == (($matrix[0].include | map($main + "-" + .platform) | sort) + [$main])
      and .holdingTag == "staged-\(.version)" and .toolsTag == "tlaplus-\(.version | split("-")[0])"
      and (.commit | test("^[0-9a-f]{40}$")))
')
version=$(jq -er .version <<<"$manifest")
tools_tag=$(jq -er .toolsTag <<<"$manifest")
holding=$(jq -er .holdingTag <<<"$manifest")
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
  local url state
  url=$(jq -er --arg registry "$registry" '$registry + "/" + (.name | sub("/"; "%2f"))' <<<"$1")
  state=$(curl --fail --silent --show-error --retry 2 --max-time 30 -H 'Cache-Control: no-cache' "$url" |
    jq -ersc --argjson manifest "$manifest" --argjson pkg "$1" --arg requirements "$2" -f scripts/npm-dist-tags.jq)
  if [ "$state" = missing ]; then
    # A stale package listing alone cannot authorize a publish.
    if ! curl --silent --show-error --retry 2 --max-time 30 -H 'Cache-Control: no-cache' \
      --write-out '\n%{http_code}' "$url/$version" |
      jq -es --arg version "$version" '. == ["version not found: \($version)", 404]' > /dev/null; then
      echo "Cannot confirm that $url/$version is unpublished" >&2
      exit 1
    fi
  fi
  printf '%s\n' "$state"
}

verify_packages() (
  local audit pkg name sha512 state signer certificate
  audit=$(mktemp -d)
  trap 'rm -rf -- "$audit"' EXIT
  while IFS= read -r pkg; do
    state=$(read_registry "$pkg" "$1")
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
    tar -xOf "$audit/package.tgz" package/package.json > "$audit/node_modules/$name/package.json"
    jq -cn --arg name "$name" --arg sha512 "$sha512" '{name:$name, sha512:$sha512}' >> "$audit/packages"
  done <<<"$packages"
  if [ -s "$audit/packages" ]; then
    jq -s --arg version "$version" '{dependencies: (map({key:.name, value:$version}) | from_entries)}' \
      "$audit/packages" > "$audit/package.json"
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

if [ "$mode" = check ]; then
  verify_packages exact
  exit
fi
if [ "$mode" = publish ]; then
  verify_packages publish
  bash scripts/check-release-tag.sh <<<"$manifest"
  while IFS= read -r pkg; do
    state=$(read_registry "$pkg" publish)
    if [ "$state" = missing ]; then
      tarball=$(jq -er .tarball <<<"$pkg")
      (
        cd "$3"
        npm publish "./$tarball" --access public --tag "$holding" --registry "$registry" \
          --provenance --ignore-scripts --fetch-retries=0
      )
      read_registry "$pkg" current
    fi
  done <<<"$packages"
fi

verify_packages current
if [ "$mode" = verify ]; then
  exit
fi
bash scripts/check-release-tag.sh <<<"$manifest"
while IFS= read -r pkg; do
  name=$(jq -er .name <<<"$pkg")
  for tag in "$tools_tag" latest; do
    tags=$(read_registry "$pkg" current)
    current=$(jq -r --arg tag "$tag" '.[$tag] // ""' <<<"$tags")
    if [ "$current" != "$version" ]; then
      npm dist-tag add "$name@$version" "$tag" --registry "$registry" --fetch-retries=0
    fi
  done
  read_registry "$pkg" exact
done <<<"$packages"
