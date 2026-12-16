#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

if [ "$#" -ne 3 ]; then
  fail "Usage: bash scripts/npm-release.sh {prepare|publish|release} <git-tag|main> <artifact-directory>"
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
  local name=$1 tarball=$2 integrity shasum
  if [ ! -f "$root/$tarball" ] || [ -L "$root/$tarball" ]; then
    fail "Expected a regular tarball at $root/$tarball"
  fi
  if ! tar -xOf "$root/$tarball" package/package.json |
    jq -ces --arg name "$name" --arg version "$version" --slurpfile matrix .github/package-matrix.json -f scripts/npm-package.jq >>"$check_log"; then
    fail "Expected $name@$version in $tarball"
  fi
  integrity=$(openssl dgst -sha512 -binary "$root/$tarball" | openssl base64 -A)
  shasum=$(openssl dgst -sha1 -r "$root/$tarball" | cut -d ' ' -f 1)
  entries+=("$(jq -cn --arg name "$name" --arg tarball "$tarball" \
    --arg integrity "sha512-$integrity" --arg shasum "$shasum" '{name:$name, tarball:$tarball, integrity:$integrity, shasum:$shasum}')")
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
  local platform platforms client directory file reference contents
  local entries=() files=()
  shopt -s dotglob nullglob
  if [ "$group" = main ]; then
    files=("$root/npm-package-main"/*)
    for client in cli mcp; do
      file="npm-package-main/tlaplus-plugin-$client-$version.tgz"
      if [ -f "$root/$file" ]; then
        add_tarball "@tlaplus-plugin/$client" "$file"
      fi
    done
    if [ "${#files[@]}" -eq 0 ] || [ "${#files[@]}" -ne "${#entries[@]}" ]; then
      fail "Expected only selected CLI or MCP tarballs in npm-package-main"
    fi
    if [ -e "$root/npm-build-cli" ] || [ -e "$root/npm-build-mcp" ]; then
      for client in cli mcp; do
        directory="npm-build-$client"
        file="tlaplus-plugin-$client-$version.tgz"
        files=("$root/$directory"/*)
        if [ "${#files[@]}" -ne 1 ]; then
          fail "Expected exactly one $client build tarball"
        fi
        add_tarball "@tlaplus-plugin/$client" "$directory/$file"
        if [ -f "$root/npm-package-main/$file" ] &&
          ! cmp -s "$root/npm-package-main/$file" "$root/$directory/$file"; then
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
       | {gitTag:(if $gitTag == "main" then null else $gitTag end), version:$version, commit:$commit, toolsTag:$toolsTag,
          packages:map(select(.tarball | startswith("npm-build-") | not))}
       + (if ($builds | length) > 0 then {builds:$builds} else {} end)'
}

if [ "$mode" = prepare ]; then
  make_manifest
  exit
fi

expected=$(make_manifest)
if ! jq -es --argjson expected "$expected" '. == [$expected]' "$root/npm-release/manifest.json" >>"$check_log"; then
  fail "Release metadata does not match this checkout, tag and tarball set"
fi

if [ "$mode" = publish ]; then
  bash scripts/npm-registry.sh publish "$GITHUB_RUN_ID" "$root" <<<"$expected"
  exit
fi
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
  clients=$(jq -er '.packages | map(.name | split("/") | last) | join(",")' <<<"$expected")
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
