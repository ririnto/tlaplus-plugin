#!/bin/sh
set -eu

previous=$(git describe --tags --abbrev=0 --match '[0-9]*.[0-9]*.[0-9]*-[0-9]*' HEAD^)
node scripts/release-version.ts "$previous"
mkdir clients
select_client() {
  client=$1
  shift
  if git diff --quiet "$previous" HEAD -- pom.xml package.json pnpm-lock.yaml scripts/build.ts LICENSE README.md "$@"; then
    return
  else
    status=$?
    if [ "$status" -ne 1 ]; then
      exit "$status"
    fi
  fi
  cp "tlaplus-plugin-$client-$version.tgz" clients/
}
version=$1
select_client cli src/cli.ts
select_client mcp src/launcher.mts src/tools.ts src/main/resources/viewer scripts/mcp-resources.json
