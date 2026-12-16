#!/bin/sh
set -eu

previous=$(git describe --tags --abbrev=0 --match '[0-9]*.[0-9]*.[0-9]*-[0-9]*' HEAD^)
node scripts/release-version.ts "$previous"
version=$1
archives=$2
mkdir clients

client_metadata() {
  manifest=$(git show "$1:package.json")
  printf '%s\n' "$manifest" | jq -ceS --arg client "$2" '{license, author, repository, engines, description, files, type} + (if $client == "mcp" then {name, bin} else {} end)'
}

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
  before=$(client_metadata "$previous" "$client")
  after=$(client_metadata HEAD "$client")
  shift
  if [ "$before" = "$after" ] &&
    unchanged -G 'esbuild@|@esbuild/' -- pnpm-lock.yaml &&
    unchanged -- pom.xml scripts/build.ts scripts/tla-version.ts tsconfig.json LICENSE "$@"; then
    return
  fi
  cp "$archives/npm-build-$client/tlaplus-plugin-$client-$version.tgz" clients/
}

select_client cli src/cli.ts src/worker.ts
select_client mcp src/launcher.mts src/tools.ts src/main/resources/viewer scripts/mcp-resources.json scripts/mcp-licenses.ts pnpm-lock.yaml
