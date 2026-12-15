# Publish and recover npm releases

The [publish workflow](../.github/workflows/publish.yaml) uses GitHub Actions OIDC on hosted runners with Node.js 24.24.0 and its bundled npm 11.21.3.
For all eight packages, the [trusted publisher](https://docs.npmjs.com/trusted-publishers/#managing-dist-tags-with-trusted-publishing) must identify `ririnto/tlaplus-plugin` and `publish.yaml`.
Enable both **Allow npm publish** and **Allow npm dist-tag** on each package.
These are separate permissions.
The workflow needs no stored npm token.
Confirm both permissions before pushing a tag.

## Publish a new version

1. Set `git_tag` to the [plugin version](../README.md#build-a-release) in `YYYY.M.D-seq` format.
2. Run `node scripts/release-version.ts "$git_tag" --json` to check the UTC date, daily sequence and npm version.
3. Push that Git tag at the reviewed release commit.
4. Record the original **Publish package** run ID and confirm its commit matches the tag.

For example, `2026.12.1-1` maps to npm version `1.8.0-2026.12.1.1` for TLA+ tools `1.8.0`.
The seven native builds have read-only permissions.
A failed, cancelled, skipped or missing build blocks all npm writes.
Preflight checks each artifact against its successful build in the same run and commit.
Each build includes a copy of the main package for testing.
Preflight compares their package manifests and records digests for the seven platform tarballs and the Linux x64 GNU build's main tarball.
One Linux publisher downloads the same artifact IDs and verifies the manifest again.

Publication is not atomic across packages.
Each platform becomes public at its exact version and under its permanent `tlaplus-<tools-version>` alias as soon as npm accepts it.
The workflow creates no temporary tags.
It downloads each platform tarball and compares its SHA-512 with the original.
It runs `npm audit signatures` against the extracted package manifests without installing or running platform code.
It checks the signed provenance against the package, digest, repository, tag, commit, workflow and original run.
Only after all seven pass does it publish the main package under the same tools alias.
It verifies all eight packages before moving `latest` on the platforms and finally the main package.
For TLA+ tools `1.8.0`, the workflow updates `tlaplus-1.8.0` and `latest` while preserving `tlaplus-1.7.4`.

After every write, the workflow checks both the npm dist-tags endpoint and the package metadata.
It retries only reads when a response still shows the exact previous tags or a new publication is still appearing.
It waits up to five minutes in total between reads, in addition to request time.
An unexpected change or timeout stops the run before the next write.

## Resume safely

GitHub Actions serializes npm writers in the `npm-release` concurrency group.
Registry writes are separate operations, so avoid concurrent manual changes.
A newer or unknown version, mismatched tag, failed read or digest mismatch stops the run.
Investigate any mismatch before resuming.

GitHub [allows reruns for 30 days](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs).
The native artifacts expire after **three days**.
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
- Use promotion-only recovery only for a successful original run with all eight packages published.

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
bash scripts/npm-registry.sh verify "$run_id" < "$artifacts/npm-release/manifest.json"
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

The release command verifies the packages and consumer tags, installs the tools dist-tag and exercises the installed MCP server without Java.
It checks the registry again and confirms the remote Git tag still points at the release commit before creating the GitHub Release with the original tarballs.
The published release triggers public registry smoke tests across all seven platforms.
