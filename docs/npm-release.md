# Finish a staged npm release

Run the release from a checkout at the release tag.
Use Bash, jq, OpenSSL, and GitHub CLI.
Use the Node.js version pinned in the [staging job](../.github/workflows/publish.yaml) and its bundled npm.

Before pushing the tag, set `git_tag` to the [plugin version](../README.md#build-a-release) in `YYYY.M.D-seq` format.
Run `node scripts/release-version.ts "$git_tag" --json` to check the UTC date and daily sequence and see the npm version.
For example, `2026.12.1-1` maps to npm version `1.7.4-2026.12.1.1` for TLA+ tools `1.7.4`.

> [!IMPORTANT]
>
> Before pushing the release tag, verify that all eight packages allow `npm stage publish` for the GitHub Actions trusted publisher in `ririnto/tlaplus-plugin` with workflow filename `publish.yaml`.
> Use a maintainer npm session with 2FA for approval and dist-tag changes.

The staging job uses OIDC and requests provenance.

- [npm staged publishing](https://docs.npmjs.com/staged-publishing/)
- [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)
- [npm dist-tags](https://docs.npmjs.com/cli/v11/commands/npm-dist-tag/)

## Check the staging run

1. Find the completed **Publish package** run triggered by the tag push.
2. Check that its tag and head commit match the release you intend to approve and that the run succeeded.
3. Set `run_id` to that run's ID and `git_tag` to its tag.
4. Download the artifacts into an empty directory.

   ```sh
   artifacts=$(mktemp -d)
   gh run download "$run_id" --repo ririnto/tlaplus-plugin --pattern 'npm-*' --dir "$artifacts"
   ```

5. Open `npm-release/manifest.json` for the tag, commit, npm version, dist-tags, and checksums of all eight preflight tarballs.
6. Open `npm-stage/submissions.ndjson` for the corresponding npm receipts.

| Record | Meaning |
| --- | --- |
| `submitted` | npm returned a matching stage ID. |
| `attempting` without `submitted` | The result remains unconfirmed, even if the job stopped before writing `unconfirmed`. |

> [!WARNING]
>
> If submission stops, suspend approval.

Use the failed step's package, version, and npm error together with `npm stage list <package-name>` and public registry reads to reconcile each attempted package.
The workflow stops at the first unconfirmed result and rejects repeat attempts.
Keep confirmed IDs and determine which submissions exist before arranging recovery.

## Approve the platform packages, then the main package

The holding tag is `staged-<npm-version>`.
Approving an older release affects its own holding tag.

1. Run `npm stage view <stage-id>` for each stage ID.
2. Match the name, version, holding tag, publisher, and SHA-1 checksum to the run evidence.
3. Approve the seven native package IDs using `npm stage approve <stage-id>` and complete each 2FA prompt.
4. Keep the result for each package.
5. Check the approvals in the registry.
   - If the check fails, wait for npm to show the approvals or investigate the reported package before proceeding.

   ```sh
   bash scripts/npm-release.sh platforms "$git_tag" "$artifacts"
   ```

6. Approve the main package ID with `npm stage approve <stage-id>` and complete the 2FA prompt.

## Move the consumer dist-tags and create the GitHub Release

Run every promotion and finalization from the same Git clone on the designated release host, using a platform in the package matrix.
Only the maintainer with release custody moves the consumer tags through the script.
The lock covers cooperating script commands in that clone and its linked worktrees.
Separate clones, other hosts, and direct npm dist-tag writes fall outside this procedure.
npm updates each dist-tag individually without a compare-and-swap operation.

```sh
bash scripts/npm-release.sh promote "$git_tag" "$artifacts"
bash scripts/npm-release.sh release "$git_tag" "$artifacts"
```

`promote` checks all eight holding tags and published tarball integrities before updating any consumer tag.
It uses `npm dist-tag add <package>@<exact-version> <tag>` for the TLA+ Tools tag and `latest`, with the main package last.
If either consumer tag points to a newer or unrecognized release, the script stops.
After an interrupted promotion, check the registry and resume the same accepted release if the guards still pass.
If a process was killed and left the lock behind, confirm it has exited before removing the empty `npm-release.lock` directory in the clone's Git common directory.

`release` checks the tarball integrities and both consumer tags.
It then installs the accepted version by its TLA+ Tools tag and starts the MCP server without Java on the maintainer's platform.
The smoke test runs with a fresh temporary home and the Node.js bin directory on its path.
If the smoke test fails, investigate the failure and rerun `release` for the same accepted release.
After a successful smoke test, the script verifies the registry state again and checks that the remote Git tag still points to the release commit before creating the GitHub Release with the original tarballs.
GitHub runs the same public registry smoke across all seven platforms after publishing the release.
