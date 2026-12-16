#!/bin/sh
set -eu

if [ "$GITHUB_REF" != refs/heads/main ] || [ -n "$RELEASE_TAG$RUN_ID" ]; then
  echo 'Choose an engine build on main or a release promotion with its original run ID.' >&2
  exit 1
fi
node scripts/tla-version.ts "$RUNTIME_VERSION"
jq -cn --arg commit "$GITHUB_SHA" '{gitTag:null, commit:$commit}' > "$RUNNER_TEMP/source.json"
bash scripts/check-release-tag.sh < "$RUNNER_TEMP/source.json"

jq -er --slurpfile project package.json '
  .include | map(.platform) | select(length == 7 and (unique | length) == 7)
  | .[] | ($project[0].name | sub("/"; "%2f")) + "-" + .
' .github/package-matrix.json > "$RUNNER_TEMP/engines"
while IFS= read -r package; do
  curl -q --silent --show-error --max-time 15 --write-out '\n%{http_code}' \
    "https://registry.npmjs.org/$package/$RUNTIME_VERSION" > "$RUNNER_TEMP/engine-response"
  jq -s --arg version "$RUNTIME_VERSION" --arg package "$package" '
    if . == ["version not found: \($version)", 404] then empty
    else error("Cannot confirm \($package)@\($version) is unpublished. Check the original run before retrying.") end
  ' "$RUNNER_TEMP/engine-response"
done < "$RUNNER_TEMP/engines"
