#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import path from "node:path";

import { object, releaseManifest } from "./npm-release-data.ts";

const cmd = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const { ARTIFACTS: artifacts, FIXTURE: fixture } = process.env;
const registry = "https://registry.npmjs.org";
const repo = "ririnto/tlaplus-plugin";
assert.ok(artifacts !== undefined && fixture !== undefined);
const runtimePath = path.join(artifacts, "runtime.json");
const pinnedPath = path.join(artifacts, "pinned.json");
const pinned = existsSync(pinnedPath)
  ? releaseManifest(readFileSync(pinnedPath, "utf-8"))
  : undefined;
const pinnedRequest =
  pinned !== undefined &&
  ((cmd === "curl" &&
    args.some(
      (arg) =>
        arg.startsWith(registry) &&
        pinned.packages.some(({ name }) =>
          decodeURIComponent(arg).includes(`/${name}`)
        )
    )) ||
    (cmd === "npm" &&
      args[0] === "audit" &&
      Object.values(
        object(
          object(JSON.parse(readFileSync("package.json", "utf-8"))).dependencies
        )
      ).includes(pinned.version)));
const engineRequest =
  existsSync(runtimePath) &&
  ((cmd === "curl" &&
    args.some(
      (arg) =>
        arg.startsWith(registry) &&
        decodeURIComponent(arg).includes("@tlaplus-plugin/runtime")
    )) ||
    (cmd === "npm" &&
      args[0] === "audit" &&
      Object.keys(
        object(
          object(JSON.parse(readFileSync("package.json", "utf-8"))).dependencies
        )
      ).length === 8));
const manifest = pinnedRequest
  ? pinned
  : releaseManifest(
      readFileSync(
        engineRequest
          ? runtimePath
          : path.join(artifacts, "npm-release", "manifest.json"),
        "utf-8"
      )
    );
const { version, gitTag, toolsTag, commit, packages } = manifest;
const delayed = path.join(fixture, "delayed-attestation");
const ref = gitTag === null ? "refs/heads/main" : `refs/tags/${gitTag}`;
appendFileSync(
  path.join(fixture, "commands.ndjson"),
  `${JSON.stringify([cmd, ...args])}\n`
);

if (cmd === "sleep") {
  assert.ok(Number(args[0]) > 0);
} else if (cmd === "git") {
  if (args[0] === "fetch") {
    assert.deepEqual(args, ["fetch", "--no-tags", "--depth=1", "origin", ref]);
  } else if (args[0] === "ls-remote") {
    assert.deepEqual(args, [
      "ls-remote",
      "--exit-code",
      "https://github.com/ririnto/tlaplus-plugin.git",
      ref,
      `${ref}^{}`
    ]);
    if (process.env.ANNOTATED_TAG === "1") {
      console.log(`tag-object\t${ref}`);
      console.log(`${commit}\t${ref}^{}`);
    } else {
      console.log(`${process.env.MOVED_TAG ?? commit}\t${ref}`);
    }
  } else if (args[1] === "HEAD") {
    console.log(
      execFileSync("git", args, {
        env: { ...process.env, PATH: process.env.REAL_GIT_PATH },
        encoding: "utf-8"
      }).trim()
    );
  } else if (args[1] === "FETCH_HEAD^{commit}") {
    console.log(process.env.MOVED_TAG ?? commit);
  } else {
    assert.deepEqual(args, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir"
    ]);
    console.log(path.join(fixture, "git-common"));
  }
} else if (cmd === "gh") {
  if (args[0] === "api") {
    const endpoint = args.at(-1);
    const source = `repos/${repo}/actions/runs/123`;
    if (endpoint === source) {
      console.log(
        JSON.stringify({
          id: 123,
          run_attempt: 2,
          event: process.env.SOURCE_EVENT ?? "push",
          repository: { full_name: repo },
          head_repository: { full_name: process.env.SOURCE_REPO ?? repo },
          path: process.env.SOURCE_WORKFLOW ?? ".github/workflows/publish.yaml",
          head_branch: process.env.SOURCE_TAG ?? gitTag,
          head_sha: commit,
          status: "completed",
          conclusion: process.env.SOURCE_RESULT ?? "success"
        })
      );
    } else if (endpoint === `${source}/jobs?filter=all&per_page=100`) {
      process.stdout.write(readFileSync(path.join(fixture, "jobs.json")));
    } else if (endpoint === `${source}/artifacts?per_page=100`) {
      process.stdout.write(readFileSync(path.join(fixture, "artifacts.json")));
    } else {
      const id =
        /^repos\/ririnto\/tlaplus-plugin\/actions\/artifacts\/(?<id>\d+)\/zip$/u.exec(
          endpoint ?? ""
        )?.groups?.id;
      assert.ok(id !== undefined);
      process.stdout.write(readFileSync(path.join(fixture, `${id}.zip`)));
    }
  } else {
    assert.deepEqual(args.slice(0, 2), ["release", "create"]);
  }
} else if (cmd === "env") {
  assert.equal(args[0], "-i");
  assert.equal(args[4], "scripts/registry-smoke.ts");
  if (process.env.FAIL_SMOKE === "1") {
    process.exitCode = 42;
  }
} else if (cmd === "npm" && args[0] === "--version") {
  console.log(process.env.FIXTURE_NPM_VERSION ?? "11.21.3");
} else if (cmd === "npm" && args[0] === "audit") {
  assert.deepEqual(args, [
    "audit",
    "signatures",
    "--json",
    "--include-attestations",
    "--registry",
    registry
  ]);
  const predicateType = "https://slsa.dev/provenance/v1";
  if (!engineRequest && existsSync(delayed)) {
    throw new Error("E404 attestation not found during signature audit");
  }
  const dependencies = object(
    object(JSON.parse(readFileSync("package.json", "utf-8"))).dependencies
  );
  const certificate = execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-nodes",
    "-keyout",
    "fixture-key.pem",
    "-outform",
    "DER",
    "-subj",
    "/CN=fixture",
    "-addext",
    `subjectAltName=URI:https://github.com/${repo}/.github/workflows/publish.yaml@${process.env.SIGNER_REF ?? ref}`
  ]).toString("base64");
  const verified = packages
    .filter(
      ({ name }) => name in dependencies && name !== process.env.MISSING_PROOF
    )
    .map(({ name, integrity }) => {
      assert.equal(dependencies[name], version);
      assert.equal(
        object(
          JSON.parse(
            readFileSync(
              path.join("node_modules", name, "package.json"),
              "utf-8"
            )
          )
        ).name,
        name
      );
      const repository = `https://github.com/${repo}`;
      const payload = {
        _type: "https://in-toto.io/Statement/v1",
        predicateType,
        subject: [
          {
            name: `pkg:npm/${name.replace("@", "%40")}@${version}`,
            digest: {
              sha512: Buffer.from(integrity.slice(7), "base64").toString("hex")
            }
          }
        ],
        predicate: {
          buildDefinition: {
            externalParameters: {
              workflow: {
                ref,
                repository,
                path: ".github/workflows/publish.yaml"
              }
            },
            internalParameters: {
              github: {
                event_name: gitTag === null ? "workflow_dispatch" : "push"
              }
            },
            resolvedDependencies: [
              {
                uri: `git+${repository}@${ref}`,
                digest: {
                  gitCommit:
                    name === process.env.WRONG_SOURCE ? "other" : commit
                }
              }
            ]
          },
          runDetails: {
            metadata: {
              invocationId: `${repository}/actions/runs/${
                process.env.PROVENANCE_RUN ?? "123"
              }/attempts/1`
            }
          }
        }
      };

      return {
        name,
        version,
        registry: `${registry}/`,
        attestationBundles: [
          {
            predicateType,
            bundle: {
              verificationMaterial: { certificate: { rawBytes: certificate } },
              dsseEnvelope: {
                payload: Buffer.from(JSON.stringify(payload)).toString("base64")
              }
            }
          }
        ]
      };
    });
  console.log(JSON.stringify({ verified, invalid: [], missing: [] }));
  if (process.env.BAD_SIGNATURE === "1") {
    process.exitCode = 42;
  }
} else {
  const stateFile = path.join(fixture, "registry.json");
  const previous = path.join(fixture, "previous.json");
  const state = object(JSON.parse(readFileSync(stateFile, "utf-8")));
  if (cmd === "curl") {
    const url = args.find((arg) => arg.startsWith(`${registry}/`));
    assert.ok(url !== undefined && url.startsWith(`${registry}/`));
    const pkg = packages.find(
      ({ name }) =>
        decodeURIComponent(url).endsWith(`/attestations/${name}@${version}`) ||
        decodeURIComponent(url).endsWith(`/${name}/dist-tags`) ||
        decodeURIComponent(url).endsWith(`/${name}/${version}`) ||
        decodeURIComponent(url).endsWith(`/${name}`) ||
        url.includes(`/${name}/-/`)
    );
    assert.ok(pkg, url);
    const { name, integrity, shasum, tarball } = pkg;
    const canonical =
      url === `${registry}/-/package/${name.replace("/", "%2f")}/dist-tags`;
    let tags = object(state[name]);
    if (
      name === packages[0].name &&
      existsSync(previous) &&
      canonical === (process.env.READBACK_API === "tags")
    ) {
      tags = object(JSON.parse(readFileSync(previous, "utf-8")));
      if (process.env.READBACK === "stale") {
        unlinkSync(previous);
      } else if (process.env.READBACK === "drift") {
        tags[toolsTag] = "1.8.0-2026.9.9.7";
      } else if (process.env.READBACK === "foreign") {
        tags.foreign = "1.8.0-2026.9.9.8";
      }
    }
    const filename = name.slice(name.indexOf("/") + 1);
    const tarballUrl = `${registry}/${name}/-/${filename}-${version}.tgz`;
    const predicateType = "https://slsa.dev/provenance/v1";
    const evidence = `${registry}/-/npm/v1/attestations/${name.replace("/", "%2f")}@${version}`;
    if (url === evidence) {
      assert.ok(!args.includes("--location") && !args.includes("-L"));
      if (
        !engineRequest &&
        name === packages.at(-1)?.name &&
        existsSync(delayed)
      ) {
        unlinkSync(delayed);
        console.log("Not Found\n404");
      } else if (
        name === packages[0].name &&
        process.env.ATTESTATION_RESPONSE !== undefined
      ) {
        console.log(process.env.ATTESTATION_RESPONSE);
      } else {
        console.log(
          JSON.stringify({
            attestations: [
              { predicateType, bundle: { dsseEnvelope: { payload: "e30=" } } }
            ]
          })
        );
        console.log(200);
      }
    } else if (canonical) {
      console.log(JSON.stringify(tags));
      console.log(200);
    } else if (decodeURIComponent(url) === `${registry}/${name}/${version}`) {
      console.log(
        process.env.VERSION_RESPONSE ?? `"version not found: ${version}"\n404`
      );
    } else if (url === tarballUrl) {
      assert.equal(args.at(-2), "--output");
      const output = args.at(-1);
      assert.ok(output !== undefined);
      writeFileSync(
        output,
        name === process.env.WRONG_BYTES
          ? "changed"
          : readFileSync(path.join(artifacts, tarball))
      );
    } else {
      assert.equal(url, `${registry}/${name.replace("/", "%2f")}`);
      console.log(
        JSON.stringify({
          name,
          "dist-tags": tags,
          versions: {
            "0.0.0-stage": {
              name,
              version: "0.0.0-stage",
              stub: process.env.INVALID_STUB !== "1"
            },
            ...Object.fromEntries(
              Object.values(tags).map((value) => [String(value), {}])
            ),
            ...(process.env.OTHER_RELEASE !== undefined && {
              [process.env.OTHER_RELEASE]: {}
            }),
            ...((pinnedRequest
              ? process.env.MISSING_PIN !== name
              : Object.values(object(state[name])).includes(version)) && {
              [version]: {
                name,
                version,
                repository: { url: `git+https://github.com/${repo}.git` },
                dist: {
                  shasum,
                  tarball: tarballUrl,
                  integrity:
                    name === process.env.WRONG_INTEGRITY ||
                    (existsSync(previous) &&
                      process.env.READBACK === "integrity")
                      ? "mismatch"
                      : integrity,
                  attestations: {
                    url: process.env.ATTESTATION_URL ?? evidence,
                    provenance: { predicateType }
                  }
                }
              }
            })
          }
        })
      );
      console.log(200);
    }
  } else {
    assert.equal(cmd, "npm");
    if (args[0] === "publish") {
      const pkg = packages.find(({ tarball }) => args[1] === `./${tarball}`);
      assert.ok(pkg);
      assert.equal(process.cwd(), artifacts);
      assert.deepEqual(args.slice(2), [
        "--access",
        "public",
        "--tag",
        toolsTag,
        "--registry",
        registry,
        "--provenance",
        "--ignore-scripts",
        "--fetch-retries=0"
      ]);
      const tags = object(state[pkg.name]);
      assert.ok(!Object.values(tags).includes(version));
      if (process.env.FAIL_PUBLISH === pkg.name) {
        process.exit(42);
      }
      if (
        process.env.READBACK_TAG === toolsTag &&
        pkg.name === packages[0].name
      ) {
        writeFileSync(previous, JSON.stringify(tags));
      }
      tags[toolsTag] = version;
      if (process.env.LOST_RECEIPT === pkg.name) {
        process.exitCode = 42;
      }
    } else {
      assert.deepEqual(args.slice(0, 2), ["dist-tag", "add"]);
      assert.deepEqual(args.slice(4), [
        "--registry",
        registry,
        "--fetch-retries=0"
      ]);
      const pkg = packages.find(({ name }) => args[2] === `${name}@${version}`);
      assert.ok(pkg);
      assert.equal(args[3], "latest");
      for (const { name } of packages) {
        assert.equal(object(state[name])[toolsTag], version);
      }
      if (process.env.FAIL_ALIAS === pkg.name && args[3] === "latest") {
        process.exitCode = 42;
      } else {
        if (
          process.env.READBACK_TAG === args[3] &&
          pkg.name === packages[0].name
        ) {
          writeFileSync(previous, JSON.stringify(state[pkg.name]));
        }
        object(state[pkg.name])[args[3]] = version;
      }
    }
    writeFileSync(stateFile, JSON.stringify(state));
  }
}
