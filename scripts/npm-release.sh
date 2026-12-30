#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

if [ "$#" -ne 3 ]; then
  fail "Usage: bash scripts/npm-release.sh {prepare|preflight|submit|check-module|promote-current|release} <git-tag|main> <artifact-directory>"
fi

mode=$1
git_tag=$2
root=$(cd "$3" && pwd -P)
if [ "$git_tag" = main ]; then
  version=$(node scripts/tla-version.ts)
  tools_tag="tlaplus-$version"
  group=runtime
else
  release=$(node scripts/release-version.ts "$git_tag" --json)
  version=$(jq -er .version <<<"$release")
  tools_tag=$(jq -er .toolsTag <<<"$release")
  group=main
fi
commit=$(git rev-parse HEAD)
check_log="$root/npm-release-checks.log"

add_tarball() {
  local name=$1 tarball=$2 packed_version=${3:-$version} identity integrity shasum
  if [ ! -f "$root/$tarball" ] || [ -L "$root/$tarball" ]; then
    fail "Expected a regular tarball at $root/$tarball"
  fi
  if ! identity=$(tar -xOf "$root/$tarball" package/package.json |
    jq -ces --arg name "$name" --arg version "$packed_version" --slurpfile matrix .github/package-matrix.json -f scripts/npm-package.jq); then
    fail "Expected $name@$packed_version in $tarball"
  fi
  printf '%s\n' "$identity" >>"$check_log"
  integrity=$(openssl dgst -sha512 -binary "$root/$tarball" | openssl base64 -A)
  shasum=$(openssl dgst -sha1 -r "$root/$tarball" | cut -d ' ' -f 1)
  entries+=("$(jq -cn --arg name "$name" --arg tarball "$tarball" \
    --arg integrity "sha512-$integrity" --arg shasum "$shasum" --argjson identity "$identity" \
    '{name:$name, version:$identity.version, tarball:$tarball, integrity:$integrity, shasum:$shasum}
     + (if $name == "tlaplus-plugin" then {dependencies:$identity.dependencies} else {} end)')")
}

runtime_contents() {
  set -e
  local member
  tar -tvf "$1" | awk -v platform="$2" '
    {
      name = $NF
      if (seen[name]++ || name !~ /^package\/(LICENSE|package\.json|dist\/[a-zA-Z0-9_-]+\.mjs)$/) exit 1
      mode = substr($1, 1, 10)
      if (name == "package/dist/tlc.mjs" || name == "package/dist/sany.mjs") {
        if (mode != "-rwxr-xr-x" && !(platform == "win32-x64" && mode == "-rw-r--r--")) exit 1
        bins++
      } else if (mode != "-rw-r--r--") exit 1
      print name
    }
    END { if (bins != 2 || !seen["package/dist/runtime.mjs"] || !seen["package/package.json"]) exit 1 }
  ' | LC_ALL=C sort | while IFS= read -r member; do
    printf '%s ' "$member"
    tar -xOf "$1" "$member" | openssl dgst -sha512
  done
}

make_manifest() {
  set -e
  local platform platforms client directory file reference contents name prefix packed_version
  local entries=() files=() clients=(cli mcp)
  shopt -s dotglob nullglob
  if [ "$group" = main ]; then
    files=("$root/npm-package-main"/*)
    if [ -e "$root/npm-build-root" ]; then clients+=(root); fi
    for client in "${clients[@]}"; do
      name="@tlaplus-plugin/$client"
      prefix="tlaplus-plugin-$client"
      if [ "$client" = root ]; then name=tlaplus-plugin; prefix=tlaplus-plugin; fi
      file="npm-package-main/$prefix-$version.tgz"
      if [ -f "$root/$file" ]; then
        add_tarball "$name" "$file"
      fi
    done
    if [ "${#files[@]}" -eq 0 ] || [ "${#files[@]}" -ne "${#entries[@]}" ]; then
      fail "Expected only selected CLI or MCP tarballs in npm-package-main"
    fi
    if [ -e "$root/npm-build-cli" ] || [ -e "$root/npm-build-mcp" ]; then
      for client in "${clients[@]}"; do
        name="@tlaplus-plugin/$client"
        prefix="tlaplus-plugin-$client"
        if [ "$client" = root ]; then name=tlaplus-plugin; prefix=tlaplus-plugin; fi
        directory="npm-build-$client"
        files=("$root/$directory"/*)
        if [ "${#files[@]}" -ne 1 ]; then
          fail "Expected exactly one $client build tarball"
        fi
        file=${files[0]##*/}
        packed_version=${file#"$prefix"-}
        packed_version=${packed_version%.tgz}
        if [ "$file" != "$prefix-$packed_version.tgz" ] ||
          [[ ! $packed_version =~ ^[0-9]+\.[0-9]+\.[0-9]+-[0-9]{4}\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
          fail "Invalid $client build filename"
        fi
        add_tarball "$name" "$directory/$file" "$packed_version"
        if [ -f "$root/npm-package-main/$prefix-$version.tgz" ] &&
          ! cmp -s "$root/npm-package-main/$prefix-$version.tgz" "$root/$directory/$file"; then
          fail "Packaged $client tarball differs from its build"
        fi
      done
    fi
  else
    platforms=$(jq -er '.include | map(.platform) | sort | select(length == 7 and unique == .) | .[]' .github/package-matrix.json)
    file="tlaplus-plugin-runtime-$version.tgz"
    reference=$(runtime_contents "$root/npm-package-linux-x64-gnu/$file" linux-x64-gnu)
    while IFS= read -r platform; do
      directory="npm-package-$platform"
      files=("$root/$directory"/*)
      if [ "${#files[@]}" -ne 2 ] || [ ! -f "$root/$directory/$file" ] || [ -L "$root/$directory/$file" ]; then
        fail "Unexpected files or conflicting runtime in $directory"
      fi
      contents=$(runtime_contents "$root/$directory/$file" "$platform")
      if [ "$contents" != "$reference" ]; then
        fail "Conflicting runtime in $directory"
      fi
      add_tarball "@tlaplus-plugin/runtime.$platform" "$directory/tlaplus-plugin-runtime.$platform-$version.tgz"
    done <<<"$platforms"
    add_tarball "@tlaplus-plugin/runtime" "npm-package-linux-x64-gnu/$file"
  fi
  printf '%s\n' "${entries[@]}" |
    jq -cs --arg gitTag "$git_tag" --arg version "$version" --arg commit "$commit" \
      --arg toolsTag "$tools_tag" \
      'map(select(.tarball | startswith("npm-build-"))) as $builds
       | map(select(.tarball | startswith("npm-build-") | not)) as $packages
       | if any($packages[]; .name == "tlaplus-plugin")
          and ($packages[-1].dependencies != ($builds | map(select(.name != "tlaplus-plugin") | {key:.name,value:.version}) | from_entries))
         then error("Integrated package pins do not match the checked client tarballs") else . end
       | {gitTag:(if $gitTag == "main" then null else $gitTag end), version:$version, commit:$commit, toolsTag:$toolsTag,
          packages:($packages | map(del(.version)))}
       + (if ($builds | length) > 0 then {builds:($builds | map(del(.version)))} else {} end)'
}

if [ "$mode" = prepare ]; then
  make_manifest
  exit
fi

expected=$(make_manifest)
if ! jq -es --argjson expected "$expected" '. == [$expected]' "$root/npm-release/manifest.json" >>"$check_log"; then
  fail "Release metadata does not match this checkout, tag and tarball set"
fi

case "$mode" in
preflight | submit | check-module | promote-current)
  bash scripts/npm-registry.sh "$mode" "$GITHUB_RUN_ID" "$root" <<<"$expected"
  exit
  ;;
esac
if [ "$mode" != release ] || [ "$group" != main ]; then
  fail "Unknown release operation: $mode"
fi

git_common_dir=$(git rev-parse --path-format=absolute --git-common-dir)
if ! (cd "$git_common_dir" && mkdir npm-release.lock); then
  fail "Cannot acquire the npm release lock. Check for another promotion or finalization."
fi
trap '(cd "$git_common_dir" && rmdir npm-release.lock)' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

bash scripts/npm-registry.sh check <<<"$expected"
runtime=$(node scripts/native-runtime.ts)
platform=$(jq -er .platform <<<"$runtime")
(
  smoke_home=$(mktemp -d)
  trap 'rm -rf -- "$smoke_home"' EXIT
  node_bin=$(jq -er .node <<<"$runtime")
  clients=$(jq -er '.packages | map(if .name == "tlaplus-plugin" then "root" else (.name | split("/") | last) end) | join(",")' <<<"$expected")
  env -i HOME="$smoke_home" PATH="${node_bin%/*}" \
    "$node_bin" scripts/registry-smoke.ts "$version" "$tools_tag" "$platform" https://registry.npmjs.org "$clients"
)
bash scripts/npm-registry.sh check <<<"$expected"
bash scripts/check-release-tag.sh <<<"$expected"
packages=$(jq -ec '.packages[]' <<<"$expected")
tarballs=()
while IFS= read -r pkg; do
  tarballs+=("$root/$(jq -r .tarball <<<"$pkg")")
done <<<"$packages"
gh release create "$git_tag" --repo ririnto/tlaplus-plugin --verify-tag --generate-notes "${tarballs[@]}"
