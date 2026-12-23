# Publish and recover npm releases

The [publish workflow](../.github/workflows/publish.yaml) uses GitHub Actions OIDC on hosted runners.
For the integrated `tlaplus-plugin` and the ten scoped packages, the [trusted publisher](https://docs.npmjs.com/trusted-publishers/#managing-dist-tags-with-trusted-publishing) must identify `ririnto/tlaplus-plugin` and `publish.yaml`.
Enable both **Allow npm publish** and **Allow npm dist-tag** on each package.
Keep stored npm tokens out of the workflow.

The initial `1.8.0-0.alpha.20261216.1` packages contain no executables.
If a client resolves that version, check its lockfile and the registry tags before running it.
Do not publish to the former `@tlaplus-mcp` scope or change its versions or tags.

## Publish the runtime

Run this step once for a new TLA+ tools version on the reviewed `main` commit.
For a client release using an existing runtime, skip to [Publish the client packages](#publish-the-client-packages).
If the engine changes after npm has accepted its version, stop and plan a new immutable version before publishing.

```sh
runtime_version=$(node scripts/tla-version.ts)
gh workflow run publish.yaml --repo ririnto/tlaplus-plugin --ref main \
  -f runtime_version="$runtime_version" -F publish_runtime=true
```

Omit `publish_runtime` to build and check the archives without writing to npm.
The workflow checks the version against [pom.xml](../pom.xml) and requires the current tip of `main`.
A new run stops before building if any engine version already exists.
For partial publication, rerun only the failed jobs in the original run.
All seven read-only builds test the MCP server with their local engine and upload the platform tarball and the shared runtime tarball.
A failed, cancelled, skipped or missing build blocks all npm writes.
Preflight compares file names and SHA-512 digests across all seven runtime copies and checks each artifact against its successful build in the same run and commit.
Windows may omit Unix execute bits on `tlc` and `sany`.
The publisher uses the Linux x64 glibc archive with both execute bits set.
One Linux publisher downloads the same artifact IDs, verifies the manifest again and publishes the seven platform packages in sequence.
After verifying those packages, it publishes `@tlaplus-plugin/runtime`.

Each engine becomes available at its exact version and permanent tools alias when npm accepts it.
The workflow creates no temporary tags.
It compares the downloaded tarballs with the original SHA-512 digests and runs `npm audit signatures` on their extracted manifests.
It checks the signed package identity, digest, repository, branch, commit, workflow and run before moving `latest`.

## Publish the client packages

1. Check the existing tags and choose the [next UTC release sequence](../README.md#build-a-release) for `git_tag`.
2. Run `node scripts/release-version.ts "$git_tag" --json` to validate the date and inspect the npm version and tools channel.
3. Push that Git tag at the reviewed release commit.
4. Record the original **Publish package** run ID and confirm its commit matches the tag.

The integrated package and both scoped clients build in parallel.
The installation check tests all three tarballs with the published runtime.
The [client selector](../.github/scripts/select-clients.sh) compares the release commit with the previous tag.
Set the version in each changed package manifest before tagging.
Each selected package must match the version derived from the tag.
The integrated package can keep its existing exact dependencies when a standalone client changes.
Before publishing the changed client packages, the publisher verifies the runtime and all seven platform tarballs, platform manifests, consumer tags and signatures.
All eight proofs must identify one `publish.yaml` dispatch on `main` at the same commit and run.
The publisher verifies each changed client tarball and its tag-push provenance before moving `latest`.
For TLA+ tools `1.8.0`, the production publication paths use `tlaplus-1.8.0`.

After every write, the workflow checks both the npm dist-tags endpoint and the package metadata.
It retries only reads when a response still shows the exact previous tags or a new publication is still appearing.
It waits up to five minutes in total between reads, in addition to request time.
An unexpected change or timeout stops the run before the next write.

## Resume safely

GitHub Actions serializes npm writers in the `npm-release` concurrency group.
One job publishes runtime and client packages and writes dist-tags, including during recovery.
Before publishing the integrated package, the job verifies the published tarball and provenance of both exact scoped versions it pins.
Each successful registry write persists if a later operation fails, so avoid concurrent manual changes.
A newer or unknown version, mismatched tag, failed read or digest mismatch stops the run.
Investigate any mismatch before resuming.

GitHub [allows reruns for 30 days](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs).
Check the [native artifact retention period](../.github/workflows/package.yml) before retrying.
A failed-only retry needs every reused archive to remain available.
A fresh manifest does not extend the lifetime of earlier uploads.
If an archive expires, stop and reconcile published bytes and provenance before planning a new release.

The workflow matches each upload to a job by name, run, commit and upload time.
It requires a unique upload from each latest successful build and rejects ambiguous or unexpected files.
An upload from a failed attempt cannot replace a missing successful upload.
Preflight ignores a manifest from an earlier attempt and uploads a new one.

- If a build failed, rerun failed jobs in that run so successful sibling uploads from earlier attempts remain eligible.
- If publication or promotion stopped, check the cause and registry visibility before rerunning failed jobs.
- After a lost response, the publisher verifies the exact version, tools alias, tarball bytes and signed provenance before skipping a completed upload.
- The job rechecks the original artifacts, skips matching publications and leaves completed tag writes in place.
- Use promotion-only recovery only for a successful original run with the client packages and their runtime published.

### Promote an already published release

Run **Publish package** from the default branch with `release_tag` and the original tag push's `run_id`.
Use the original run while its artifacts are available.

```sh
gh workflow run publish.yaml --repo ririnto/tlaplus-plugin --ref main \
  -f release_tag="$git_tag" -f run_id="$run_id"
```

Only the read-only verification job can read artifacts from another run.
It checks the source repository, successful push, workflow, tag and commit, verifies each ZIP digest and reconstructs the release manifest from the original tarballs.
The npm job receives the verified manifest and can only update dist-tags on this path.
If any package or matching tools alias is missing, promotion stops.
Keep the original tag push run ID for finalization.

To repeat just the registry and signature checks locally, use the verified manifest from that run with the same Node.js and npm versions.

```sh
bash scripts/npm-registry.sh check-published "$run_id" < "$artifacts/npm-release/manifest.json"
```

## Create the GitHub Release

The release custodian performs this step from a clean checkout of the release tag on the designated release host.
Use the same Node.js and npm versions, Bash, jq, OpenSSL and GitHub CLI on a platform in the package matrix.
After the consumer tags have been verified, download the original artifacts into an empty directory.

```sh
artifacts=$(mktemp -d)
gh run download "$run_id" --repo ririnto/tlaplus-plugin --pattern 'npm-*' --dir "$artifacts"
bash scripts/npm-release.sh release "$git_tag" "$artifacts"
```

The release command verifies the packages and consumer tags, installs the tools dist-tag and exercises the released clients without Java.
It checks the registry again and confirms the remote Git tag still points at the release commit before creating the GitHub Release with the selected client tarballs.
The published release triggers public registry smoke tests across all seven platforms.
