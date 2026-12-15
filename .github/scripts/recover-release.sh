#!/usr/bin/env bash
set -euo pipefail

tag=$1
run_id=$2
repo=ririnto/tlaplus-plugin
if [ "$GITHUB_REPOSITORY" != "$repo" ] || [ "$GITHUB_REF" != "refs/heads/$DEFAULT_BRANCH" ] ||
  [ "$GITHUB_EVENT_NAME" != workflow_dispatch ] || [[ ! $run_id =~ ^[1-9][0-9]*$ ]]; then
  echo "Expected a default-branch dispatch with the original tag push run ID" >&2
  exit 1
fi

node scripts/release-version.ts "$tag" >&2
git fetch --no-tags --depth=1 origin "refs/tags/$tag"
commit=$(git rev-parse 'FETCH_HEAD^{commit}')
run="repos/$repo/actions/runs/$run_id"
attempt=$(gh api "$run" | jq -es --arg repo "$repo" --arg tag "$tag" --arg commit "$commit" --arg id "$run_id" '
  if length == 1 and (.[0] | (.id | tostring) == $id and .repository.full_name == $repo and .head_repository.full_name == $repo
  and .path == ".github/workflows/publish.yaml" and .event == "push"
  and .head_branch == $tag and .head_sha == $commit
  and .status == "completed" and .conclusion == "success" and (.run_attempt | type == "number" and . >= 1))
  then .[0].run_attempt else false end
')

root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
git show "$commit:.github/workflows/publish.yaml" >"$root/workflow"
gh api --paginate "$run/jobs?filter=all&per_page=100" >"$root/run.json"
gh api --paginate "$run/artifacts?per_page=100" >>"$root/run.json"
jq -ers --arg phase recover --argjson attempt "$attempt" --rawfile workflow "$root/workflow" --arg id "$run_id" --arg tag "$tag" --arg commit "$commit" \
  --slurpfile matrix .github/package-matrix.json -f .github/scripts/release-artifacts.jq "$root/run.json" >"$root/artifacts.tsv"
while IFS=$'\t' read -r name id digest; do
  gh api "repos/$repo/actions/artifacts/$id/zip" >"$root/artifact.zip"
  printf '%s  %s\n' "$digest" "$root/artifact.zip" | sha256sum --check >&2
  mkdir "$root/$name"
  unzip -Z1 "$root/artifact.zip" | sort >"$root/files"
  if ! sort -cu "$root/files"; then
    echo "Duplicate file in $name" >&2
    exit 1
  fi
  while IFS= read -r file; do
    case "$name/$file" in
    npm-release/manifest.json | npm-stage/submissions.ndjson) ;;
    npm-package-*/*.tgz)
      if [[ ! $file =~ ^[a-z0-9][a-z0-9.-]*\.tgz$ ]]; then
        echo "Invalid package filename in $name" >&2
        exit 1
      fi
      ;;
    *)
      echo "Unexpected file in $name" >&2
      exit 1
      ;;
    esac
    unzip -p "$root/artifact.zip" "$file" >"$root/$name/$file"
  done <"$root/files"
done <"$root/artifacts.tsv"

expected=$(bash scripts/npm-release.sh prepare "$tag" "$root" | jq -ce --arg commit "$commit" '.commit = $commit')
jq -es --argjson expected "$expected" '. == [$expected]' "$root/npm-release/manifest.json" >&2
if [ -d "$root/npm-stage" ]; then
  jq -es --argjson manifest "$expected" -f .github/scripts/npm-submissions.jq "$root/npm-stage/submissions.ndjson" >&2
fi
printf '%s\n' "$expected"
