#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

if [ "$#" -ne 3 ]; then
  fail "Usage: bash scripts/npm-release.sh {prepare|publish|release} <git-tag> <artifact-directory>"
fi

mode=$1
git_tag=$2
root=$(cd "$3" && pwd -P)
release=$(node scripts/release-version.ts "$git_tag" --json)
version=$(jq -er .version <<<"$release")
tools_tag=$(jq -er .toolsTag <<<"$release")
commit=$(git rev-parse HEAD)
main=$(jq -er .name package.json)
stem=${main#@}
stem=${stem/\//-}
check_log="$root/npm-release-checks.log"

add_tarball() {
  local name=$1 prefix=$2 tarball packed integrity shasum
  tarball="$prefix$version.tgz"
  if [ ! -f "$root/$tarball" ] || [ -L "$root/$tarball" ]; then
    fail "Expected a regular tarball at $root/$tarball"
  fi
  if ! packed=$(tar -xOf "$root/$tarball" package/package.json |
    jq -ces --arg name "$name" --arg version "$version" --arg main "$main" '
      select(length == 1) | .[0]
      | select(.name == $name and .version == $version
          and .repository.url == "git+https://github.com/ririnto/tlaplus-plugin.git"
          and .tag == null and .private != true and .scripts == null
          and .dependencies == null and .peerDependencies == null
          and (if $name == $main then .publishConfig == {access:"public"}
              and .os == null and .cpu == null and .libc == null
            else ($name | ltrimstr($main + "-") | split("-")) as $platform
              | .os == [$platform[0]] and .cpu == [$platform[1]]
                and .libc == (if $platform[2] == "gnu" then ["glibc"]
                  elif $platform[2] == "musl" then ["musl"] else null end)
                and .optionalDependencies == null and .publishConfig == null end))'); then
    fail "Expected $name@$version in $tarball"
  fi
  if [ "$name" = "$main" ]; then
    if ! jq -e --argjson deps "$dependencies" '.optionalDependencies == $deps' <<<"$packed" >>"$check_log"; then
      fail "Expected all platform dependencies at $version in $tarball"
    fi
    local copy target files
    shopt -s dotglob nullglob
    while IFS= read -r target; do
      copy="npm-package-$target/$stem-$version.tgz"
      files=("$root/npm-package-$target"/*)
      if [ "${#files[@]}" -ne 2 ]; then
        fail "Unexpected files in npm-package-$target"
      fi
      if [ "$copy" != "$tarball" ]; then
        if [ ! -f "$root/$copy" ] || [ -L "$root/$copy" ] || ! tar -xOf "$root/$copy" package/package.json |
          jq -es --argjson expected "$packed" '. == [$expected]' >>"$check_log"; then
          fail "Conflicting main package in $copy"
        fi
      fi
    done <<<"$platforms"
  fi
  integrity=$(openssl dgst -sha512 -binary "$root/$tarball" | openssl base64 -A)
  shasum=$(openssl dgst -sha1 -r "$root/$tarball" | cut -d ' ' -f 1)
  entries+=("$(jq -cn --arg name "$name" --arg tarball "$tarball" \
    --arg integrity "sha512-$integrity" --arg shasum "$shasum" '{name:$name, tarball:$tarball, integrity:$integrity, shasum:$shasum}')")
}

make_manifest() {
  set -e
  local platform platforms dependencies
  local entries=()
  platforms=$(jq -er '.include | map(.platform) | sort[]' .github/package-matrix.json)
  dependencies=$(jq -nc --arg main "$main" --arg version "$version" --arg platforms "$platforms" \
    '$platforms | split("\n") | map({key: ($main + "-" + .), value: $version}) | from_entries')
  while IFS= read -r platform; do
    add_tarball "$main-$platform" "npm-package-$platform/$stem-$platform-"
  done <<<"$platforms"
  add_tarball "$main" "npm-package-linux-x64-gnu/$stem-"
  printf '%s\n' "${entries[@]}" |
    jq -cs --arg gitTag "$git_tag" --arg version "$version" --arg commit "$commit" \
      --arg toolsTag "$tools_tag" \
      '{gitTag:$gitTag, version:$version, commit:$commit, toolsTag:$toolsTag, packages:.}'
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
if [ "$mode" != release ]; then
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
  env -i HOME="$smoke_home" PATH="${node_bin%/*}" \
    "$node_bin" scripts/registry-smoke.ts "$version" "$tools_tag" "$platform" https://registry.npmjs.org
)
bash scripts/npm-registry.sh check <<<"$expected"
bash scripts/check-release-tag.sh <<<"$expected"
packages=$(jq -ec '.packages[]' <<<"$expected")
tarballs=()
while IFS= read -r pkg; do
  tarballs+=("$root/$(jq -r .tarball <<<"$pkg")")
done <<<"$packages"
gh release create "$git_tag" --repo ririnto/tlaplus-plugin --verify-tag --generate-notes "${tarballs[@]}"
