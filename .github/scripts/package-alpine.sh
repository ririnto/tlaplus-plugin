#!/bin/sh
set -eu

apk add --no-cache binutils build-base ca-certificates git linux-headers maven unzip zlib-dev
mkdir /build /opt/liberica
tar -xf /inputs/source.tar -C /build
tar -xf /inputs/nik.tar.gz -C /opt/liberica --strip-components=1
cd /build
git init --quiet
export JAVA_HOME=/opt/liberica GRAALVM_HOME=/opt/liberica
export PATH="/opt/liberica/bin:$PATH"
node scripts/native-runtime.ts "$EXPECTED_PLATFORM"
echo "Alpine $(cat /etc/alpine-release)"
native-image --version
mvn --version

unzip -q /inputs/bun.zip -d /opt
mv /opt/bun-linux-*-musl/bun /usr/local/bin/bun
bun install --frozen-lockfile
package_check=${PACKAGE_CHECK:-check:test:distribution}
bun run "$package_check"
if [ "$package_check" = check:test:distribution ]; then
  bun run check:ultracite
  bun run run-p check:workflows check:test:workflows
fi

readelf -lW "packages/$EXPECTED_PLATFORM/tlaplus-server" | grep -F "Requesting program interpreter: /lib/ld-musl-"
readelf -dW "packages/$EXPECTED_PLATFORM/tlaplus-server"
if readelf --version-info -W "packages/$EXPECTED_PLATFORM/tlaplus-server" | grep -Fq "GLIBC_"; then
  echo "The musl executable unexpectedly requires glibc symbols" >&2
  exit 1
fi
