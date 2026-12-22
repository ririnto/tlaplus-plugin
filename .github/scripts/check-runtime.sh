#!/bin/bash
set -eu

full_suite() {
  printf '%s\n' native=true viewer=true published=false
  exit 0
}

if [[ $# != 3 ]] ||
  ! parents=$(git rev-list --parents -n 1 HEAD) ||
  [[ $parents != "$3 $1 $2" ]]; then
  echo 'Could not verify the PR merge commit and its parents; selecting full coverage.' >&2
  full_suite
fi

changes=$(mktemp) || full_suite
trap 'rm -f "$changes"' EXIT
# Report renames as deletion and addition so both paths are classified.
if ! git diff --name-status -z --no-renames --no-ext-diff --ignore-submodules=none "$1" "$3" -- > "$changes"; then
  echo 'Could not read the PR diff; selecting full coverage.' >&2
  full_suite
fi

viewer=false
published=false
while IFS= read -r -d '' status; do
  IFS= read -r -d '' file || full_suite
  case "$status" in
    A|M|D) ;;
    *) full_suite ;;
  esac

  case "$file" in
    README.md)
      # Client packaging copies this file from the repository root.
      [[ $status != D ]] || full_suite
      ;;
    AGENTS.md|docs/*.md|.github/pull_request_template.md) ;;
    apps/mcp/resources/viewer/behavior.html|tests/behavior-viewer.test.ts)
      viewer=true
      ;;
    apps/cli/src/*.ts|apps/mcp/src/*.ts|apps/plugin/src/*.ts)
      published=true
      ;;
    *) full_suite ;;
  esac
done < "$changes"

printf '%s\n' native=false "viewer=$viewer" "published=$published"
