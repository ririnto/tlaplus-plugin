#!/usr/bin/env bash
set -euo pipefail

mode=$1
run_id=${2:-}
manifest=$(jq -ces --slurpfile matrix .github/package-matrix.json '
  select(length == 1) | .[0]
  | "@tlaplus-plugin/runtime" as $runtime
  | ($matrix[0].include | map($runtime + "." + .platform) | sort) as $engines
  | (.packages | map(.name)) as $names
  | select(($engines | unique | length) == 7 and ($engines | length) == 7
      and (if .gitTag == null then $names == ($engines + [$runtime]) and (.version | contains("-") | not)
           else (["@tlaplus-plugin/cli", "@tlaplus-plugin/mcp", "tlaplus-plugin"]
             | map(select(. as $name | $names | index($name)))) == $names
             and ($names | length) > 0 end)
      and .toolsTag == "tlaplus-\(.version | split("-")[0])"
      and (.commit | test("^[0-9a-f]{40}$")))
')
version=$(jq -er .version <<<"$manifest")
tools_tag=$(jq -er .toolsTag <<<"$manifest")
packages=$(jq -ec '.packages[]' <<<"$manifest")
registry=https://registry.npmjs.org

if [ "$mode" != check ] && [[ ! $run_id =~ ^[1-9][0-9]*$ ]]; then
  echo "Expected the original publication run ID" >&2
  exit 1
fi
case "$mode" in
preflight | submit | check-module | promote-current)
  case "$GITHUB_EVENT_NAME" in
  push)
    if [ "$GITHUB_RUN_ID" != "$run_id" ] || ! jq -e --arg sha "$GITHUB_SHA" --arg ref "$GITHUB_REF" \
      '.commit == $sha and "refs/tags/\(.gitTag)" == $ref' <<<"$manifest"; then
      echo "Expected the current tag push" >&2
      exit 1
    fi
    ;;
  workflow_dispatch)
    if [ "$GITHUB_REF" != refs/heads/main ] || [ "$GITHUB_RUN_ID" != "$run_id" ] ||
      [ "$version" != "${RUNTIME_VERSION:-}" ] ||
      ! jq -e --arg sha "$GITHUB_SHA" '.commit == $sha and .gitTag == null' <<<"$manifest"; then
      echo "Expected a main dispatch for the requested engine version" >&2
      exit 1
    fi
    ;;
  *) echo "Unexpected npm release operation" >&2; exit 1 ;;
  esac
  ;;
promote)
  if [ "$GITHUB_EVENT_NAME" != workflow_dispatch ] || [ "$GITHUB_REF" != "refs/heads/$DEFAULT_BRANCH" ] ||
    ! jq -e --arg tag "$RELEASE_TAG" '.gitTag == $tag' <<<"$manifest"; then
    echo "Expected a default-branch promotion of the verified tag" >&2
    exit 1
  fi
  ;;
check | check-published) ;;
*) echo "Unexpected npm release operation" >&2; exit 1 ;;
esac
case "$mode" in
submit | promote-current | promote)
  if [ "$GITHUB_REPOSITORY" != ririnto/tlaplus-plugin ] ||
    [ -z "$ACTIONS_ID_TOKEN_REQUEST_URL" ] || [ -z "$ACTIONS_ID_TOKEN_REQUEST_TOKEN" ] ||
    [ -n "${NODE_AUTH_TOKEN:-}${NPM_TOKEN:-}" ]; then
    echo "Expected GitHub Actions OIDC without a stored npm token" >&2
    exit 1
  fi
  if ! npm --version | grep -Fx 11.21.3; then
    echo "Expected npm 11.21.3 for trusted publishing and dist-tags" >&2
    exit 1
  fi
  ;;
esac
selected=""
if [ "$mode" = submit ] || [ "$mode" = check-module ]; then
  selected=$(jq -ec --arg name "${PACKAGE_NAME:-}" '[.packages[] | select(.name == $name)] | select(length == 1) | .[0]' <<<"$manifest")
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
    if [ "$state" != pending ]; then
      if [ "$state" = missing ] && ! "${get[@]}" "$registry/$name/$version" |
        jq -s --arg version "$version" '
          if . == ["version not found: \($version)", 404] then empty else error("Unexpected version response") end
        '; then
        echo "Cannot confirm that $name@$version is unpublished" >&2
        exit 1
      fi
      if [ "$check_attestations" != true ]; then
        printf '%s\n' "$canonical"
        return
      fi
      if [ "$state" = missing ]; then
        echo missing
        return
      fi
      response=$("${get[@]}" "$state")
      if [ "${response##*$'\n'}" != 404 ]; then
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
        printf '%s\n' "$canonical"
        return
      fi
    fi
  done
  echo "Timed out confirming $name@$version under ${4:-attestations}. Reconcile npm before retrying." >&2
  exit 1
}

check_packages() (
  local audit pkg name sha512 state signer certificate metadata
  audit=$(mktemp -d)
  trap 'rm -rf -- "$audit"' EXIT
  while IFS= read -r pkg; do
    if [ "$1" = reuse ] || [ "$1" = pinned ]; then
      name=$(jq -er '.name | sub("/"; "%2f")' <<<"$pkg")
      metadata=$(curl -q --fail --silent --show-error --max-time 15 "$registry/$name" --write-out '\n%{http_code}')
      pkg=$(jq -ces --arg version "$version" --argjson pkg "$pkg" '
        select(length == 2 and .[1] == 200) | .[0].versions[$version].dist
        | select((.integrity | test("^sha512-[A-Za-z0-9+/]{86}==$")) and (.shasum | test("^[a-f0-9]{40}$")))
        | $pkg + {integrity, shasum}' <<<"$metadata")
    fi
    state=$(read_registry --audit "$pkg" "${1/reuse/exact}")
    if [ "$state" != missing ]; then
      name=$(jq -er .name <<<"$pkg")
      curl --fail --silent --show-error --retry 2 --max-time 90 \
        "$registry/$name/-/${name#*/}-$version.tgz" --output "$audit/package.tgz"
      sha512=$(jq -er '.integrity | ltrimstr("sha512-")' <<<"$pkg" | openssl base64 -d -A | od -An -v -tx1 | tr -d ' \n')
      if ! openssl dgst -sha512 -r "$audit/package.tgz" | cut -d ' ' -f 1 | grep -Fx "$sha512" >"$audit/digest"; then
        echo "Registry tarball digest mismatch for $name@$version" >&2
        exit 1
      fi
      mkdir -p "$audit/node_modules/$name"
      tar -xOf "$audit/package.tgz" package/package.json >"$audit/node_modules/$name/package.json"
      if [ "$1" = reuse ] || [ "$1" = pinned ]; then
        jq -es --arg name "$name" --arg version "$version" --slurpfile matrix .github/package-matrix.json -f scripts/npm-package.jq \
          "$audit/node_modules/$name/package.json" >"$audit/identity"
      fi
      jq -cn --arg name "$name" --arg sha512 "$sha512" '{name:$name, sha512:$sha512}' >>"$audit/packages"
    fi
  done <<<"${2:-$packages}"
  if [ -s "$audit/packages" ]; then
    jq -s --arg version "$version" '{dependencies: (map({key:.name, value:$version}) | from_entries)}' \
      "$audit/packages" >"$audit/package.json"
    signer=$(jq -er '"URI:https://github.com/ririnto/tlaplus-plugin/.github/workflows/publish.yaml@" +
      (if .gitTag == null then "refs/heads/main" else "refs/tags/\(.gitTag)" end)' <<<"$manifest")
    (cd "$audit" && npm audit signatures --json --include-attestations --registry "$registry") |
      jq -ers --slurpfile expected "$audit/packages" --argjson manifest "$manifest" \
        --arg runId "$run_id" -f scripts/npm-provenance.jq |
      while IFS=$'\t' read -r name certificate; do
        if ! printf '%s' "$certificate" | openssl base64 -d -A | openssl x509 -inform DER -noout -ext subjectAltName |
          sed 's/^[[:space:]]*//' | grep -Fx "$signer" >"$audit/signer"; then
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

check_engines() {
  local version=${version%%-*} run_id="" manifest packages
  manifest=$(jq -cn --arg runtime "@tlaplus-plugin/runtime" --arg version "$version" --arg toolsTag "$tools_tag" \
    --slurpfile matrix .github/package-matrix.json '
      {version:$version, toolsTag:$toolsTag, packages:(($matrix[0].include | map({name:($runtime + "." + .platform)})) + [{name:$runtime}])}')
  packages=$(jq -ec '.packages[]' <<<"$manifest")
  check_packages reuse
}

check_existing_clients() (
  local name version date tag run_id="" manifest packages
  jq -r '.[] | [.key,.value] | @tsv' <<<"$1" | while IFS=$'\t' read -r name version; do
    date=${version#*-}
    tag="${date%.*}-${date##*.}"
    if [ "$(node scripts/release-version.ts "$tag")" != "$version" ]; then
      echo "Invalid root dependency version for $name" >&2
      exit 1
    fi
    manifest=$(jq -cn --arg version "$version" --arg tag "$tag" --arg toolsTag "$tools_tag" \
      '{version:$version, gitTag:$tag, toolsTag:$toolsTag}')
    packages=$(jq -cn --arg name "$name" '{name:$name}')
    check_packages pinned
  done
)

root_dependencies=$(jq -ec '
  .version as $version
  | .packages as $packages
  | [$packages[] | select(.name == "tlaplus-plugin")] as $roots
  | if ($roots | length) == 0 then []
    else $roots[0].dependencies | to_entries
      | if (map(.key) | sort) != ["@tlaplus-plugin/cli","@tlaplus-plugin/mcp"]
        or any(.[]; (.value | test("^[0-9]+\\.[0-9]+\\.[0-9]+-[0-9]{4}\\.[0-9]+\\.[0-9]+\\.[0-9]+$") | not))
        or any(.[]; . as $pin | any($packages[]; .name == $pin.key) != ($pin.value == $version))
        then error("Root pins must match the selected scoped clients") else . end
    end
' <<<"$manifest")

if [ "$mode" != submit ] && [ "$mode" != check-module ]; then
  if [ "$(jq -r .gitTag <<<"$manifest")" != null ]; then
    check_engines
  fi
  if [ "$root_dependencies" != "[]" ]; then
    check_existing_clients "$(jq -ec --arg version "$version" 'map(select(.value != $version))' <<<"$root_dependencies")"
  fi
fi
case "$mode" in
check)
  check_packages exact
  exit
  ;;
preflight)
  check_packages publish
  exit
  ;;
submit)
  case "$(jq -er .name <<<"$selected")" in
  @tlaplus-plugin/runtime)
    check_packages current "$(jq -ec '.packages[:-1][]' <<<"$manifest")"
    ;;
  tlaplus-plugin)
    check_existing_clients "$(jq -ec --arg version "$version" 'map(select(.value != $version))' <<<"$root_dependencies")"
    clients=$(jq -c '.packages[] | select(.name != "tlaplus-plugin")' <<<"$manifest")
    if [ -n "$clients" ]; then
      check_packages current "$clients"
    fi
    ;;
  esac
  check_packages publish "$selected"
  publish_missing "$selected" "$3"
  exit
  ;;
check-module)
  check_packages current "$selected"
  exit
  ;;
esac
check_packages current
if [ "$mode" = check-published ]; then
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
