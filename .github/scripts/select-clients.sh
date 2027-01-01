#!/bin/sh
set -eu

previous=$(git describe --tags --abbrev=0 --match '[0-9]*.[0-9]*.[0-9]*-[0-9]*' HEAD^)
node scripts/release-version.ts "$previous"
version=$1
archives=$2
mkdir clients

unchanged() {
  if git diff --quiet "$previous" HEAD "$@"; then
    return 0
  else
    status=$?
    if [ "$status" -ne 1 ]; then
      exit "$status"
    fi
    return 1
  fi
}

select_client() {
  client=$1
  dependencies=$2
  shift 2
  if unchanged -G "$dependencies" -- bun.lock &&
    unchanged -- examples/replay pom.xml scripts/build.ts scripts/pack.ts scripts/tla-version.ts tsconfig.json LICENSE "$@"; then
    return
  fi
  cp "$archives/npm-build-$client/tlaplus-plugin-$client-$version.tgz" clients/
}

bundler='"esbuild(@|")|@esbuild/'
select_client cli "$bundler" apps/cli packages/runtime/src/sany.ts packages/runtime/src/tlc.ts packages/runtime/src/worker.ts
select_client mcp "$bundler|\"(@modelcontextprotocol/(server|core)|@opentelemetry/api|zod)(@|\")" \
  apps/mcp skills scripts/mcp-resources.json scripts/mcp-licenses.ts

root_metadata() {
  git show "$1:package.json" | jq -cesS '
    select(length == 1) | .[0] | {name,version,bin,files,dependencies,license,author,repository,engines,description,type,publishConfig}'
}

previous_root=$(root_metadata "$previous")
current_root=$(root_metadata HEAD)
if [ "$previous_root" != "$current_root" ] || ! unchanged -- apps/plugin LICENSE; then
  cp "$archives/npm-build-root/tlaplus-plugin-$version.tgz" clients/
fi
