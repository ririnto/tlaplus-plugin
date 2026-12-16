#!/bin/sh
set -eu

if git diff --quiet "$1" HEAD -- pom.xml src/main/kotlin src/main/resources/META-INF \
  packages src/native-platform.ts src/runtime.ts src/runner.ts src/sany.ts src/tlc.ts src/worker.ts scripts/build.ts scripts/pack.ts scripts/jvm.ts \
  scripts/tla-version.ts scripts/native-runtime.ts .github/package-matrix.json \
  .github/scripts/package-alpine.sh .github/scripts/liberica-musl.jq .github/workflows/package.yml
then
  echo 'native=false'
else
  result=$?
  if [ "$result" -ne 1 ]; then
    exit "$result"
  fi
  echo 'native=true'
fi
