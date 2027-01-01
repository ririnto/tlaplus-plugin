import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  accessSync,
  appendFileSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { nativePlatform } from "../packages/runtime/src/native-platform.ts";
import { array, object, releaseManifest } from "./fixtures/npm-release-data.ts";

const main = "@tlaplus-plugin/mcp";
const runtime = "@tlaplus-plugin/runtime";
const cli = "@tlaplus-plugin/cli";
const platforms = [
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64-gnu",
  "linux-arm64-musl",
  "linux-x64-gnu",
  "linux-x64-musl",
  "win32-x64"
];
const names = [cli, main];
const tag = "2026.9.9-9";
const version = "1.8.0-2026.9.9.9";
const engineVersion = "1.8.0";
const engines = [
  ...platforms.map((platform) => `${runtime}.${platform}`),
  runtime
];
const enginePaths: string[] = [];
const tools = "tlaplus-1.8.0";
const repo = fileURLToPath(new URL("../", import.meta.url));
const shim = fileURLToPath(
  new URL("fixtures/npm-release-command.ts", import.meta.url)
);
const baseEnv = {
  HOME: process.env.HOME,
  PATH: [path.dirname(process.execPath), process.env.PATH]
    .filter(Boolean)
    .join(path.delimiter)
};
let root: string;
let bin: string;
const paths: string[] = [];
let manifest: ReturnType<typeof releaseManifest>;

/**
 * @param command - Executable to run.
 * @param args - Command arguments.
 * @param options - Working directory and environment.
 * @param [status] - Expected exit.
 * @param [input] - Standard input.
 */
const run = async (
  command: string,
  args: string[],
  { cwd, env }: { cwd: string; env: NodeJS.ProcessEnv },
  status: number | null = 0,
  input?: string
) => {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"]
  });
  child.stdin.end(input);
  const [stdout, stderr, exit] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close")
  ]);
  const code: unknown = exit.at(0);
  assert.ok(code === null || typeof code === "number");
  if (status !== null) {
    assert.equal(code, status, stdout + stderr);
  }
  return { stdout, stderr, status: code };
};

/**
 * @param args - npm arguments.
 * @param [cwd] - Source package directory.
 */
const realNpm = async (args: string[], cwd: string) => {
  const { stdout, stderr } = await run(
    "npm",
    [
      ...args,
      "--offline",
      "--userconfig=/dev/null",
      "--cache",
      path.join(root, "cache")
    ],
    { cwd, env: baseEnv }
  );
  process.stderr.write(stderr);
  return stdout;
};

const runPublication = async (
  artifacts: string,
  engine: boolean,
  options: { cwd: string; env: NodeJS.ProcessEnv },
  status: number
) => {
  const execute = async (operation: string, name?: string) =>
    await run(
      "bash",
      ["scripts/npm-release.sh", operation, engine ? "main" : tag, artifacts],
      { ...options, env: { ...options.env, PACKAGE_NAME: name } },
      null
    );
  let result = await execute("preflight");
  if (result.status === 0) {
    const release = releaseManifest(
      readFileSync(
        path.join(artifacts, "npm-release", "manifest.json"),
        "utf-8"
      )
    );
    const dependent = engine ? runtime : "tlaplus-plugin";
    const independent = release.packages.filter(
      (pkg) => pkg.name !== dependent
    );
    const stages = [
      ...independent.map((pkg) => ["submit", pkg.name] as const),
      ...independent.map((pkg) => ["check-module", pkg.name] as const),
      ...(release.packages.some((pkg) => pkg.name === dependent)
        ? [["submit", dependent] as const, ["check-module", dependent] as const]
        : []),
      ["promote-current", undefined] as const
    ];
    const advance = async (
      current: Awaited<ReturnType<typeof execute>>,
      index: number
    ): Promise<Awaited<ReturnType<typeof execute>>> => {
      const stage = stages.at(index);
      if (current.status !== 0 || stage === undefined) {
        return current;
      }
      const next = await execute(stage[0], stage[1]);
      return await advance(
        {
          ...next,
          stdout: current.stdout + next.stdout,
          stderr: current.stderr + next.stderr
        },
        index + 1
      );
    };
    result = await advance(result, 0);
  }
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result;
};

/**
 * @param artifacts - Packaged release artifacts.
 * @param fixtureEnv - Release command environment.
 * @param mode - Release command.
 * @param [status] - Expected process exit.
 * @param [env] - Fixture overrides.
 */
const runRelease = async (
  artifacts: string,
  fixtureEnv: NodeJS.ProcessEnv,
  mode: string,
  status = 0,
  env: NodeJS.ProcessEnv = {}
) => {
  const engine = fixtureEnv.RUNTIME_VERSION !== undefined;
  const dispatch = engine || mode === "recover" || mode === "promote";
  const options = {
    cwd: repo,
    env: {
      ...fixtureEnv,
      GITHUB_REPOSITORY: "ririnto/tlaplus-plugin",
      DEFAULT_BRANCH: "main",
      GITHUB_EVENT_NAME: dispatch ? "workflow_dispatch" : "push",
      GITHUB_REF: dispatch ? "refs/heads/main" : `refs/tags/${tag}`,
      GITHUB_RUN_ID: "123",
      RELEASE_TAG: mode === "engine-check" ? "" : tag,
      RUN_ID: "",
      RUNNER_TEMP: fixtureEnv.FIXTURE,
      GITHUB_SHA: manifest?.commit,
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.invalid",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture",
      ...env
    }
  };
  if (mode === "engine-check") {
    return await run(
      "/bin/sh",
      [".github/scripts/check-engine-release.sh"],
      options,
      status
    );
  }
  if (mode === "recover") {
    return await run(
      "bash",
      [".github/scripts/recover-release.sh", tag, "123"],
      options,
      status
    );
  }
  if (mode === "promote" || mode === "check-published") {
    return await run(
      "bash",
      ["scripts/npm-registry.sh", mode, "123"],
      mode === "promote"
        ? options
        : { cwd: repo, env: { ...fixtureEnv, ...env } },
      status,
      JSON.stringify(manifest)
    );
  }
  if (mode === "publish") {
    return await runPublication(artifacts, engine, options, status);
  }
  return await run(
    "bash",
    ["scripts/npm-release.sh", mode, engine ? "main" : tag, artifacts],
    options,
    status
  );
};

/**
 * @param tasks - Operations that share the temporary root.
 */
const finishAll = async <T>(tasks: Promise<T>[]) => {
  const results = await Promise.allSettled(tasks);
  return results.map((result) => {
    if (result.status === "rejected") {
      throw new Error("Release test operation failed", {
        cause: result.reason
      });
    }
    return result.value;
  });
};

/** @param file - Record file. */
const readRecords = (file: string) => {
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf-8").trim().split("\n");
};

const buildJobs = (commit: string) =>
  platforms.map((platform) => ({
    name: `Build and check release packages / Native package (${platform})`,
    run_id: 123,
    head_sha: commit,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    started_at: "2026-12-14T22:00:00Z",
    completed_at: "2026-12-14T22:30:00Z"
  }));

const scenario = (group: "runtime" | "main" = "main") => {
  const workspace = mkdtempSync(path.join(root, "scenario "));
  const artifacts = path.join(workspace, "release artifacts");
  cpSync(path.join(root, group), artifacts, {
    recursive: true
  });
  mkdirSync(path.join(workspace, "git-common"));
  return {
    artifacts,
    workspace,
    invoke: runRelease.bind(null, artifacts, {
      ...baseEnv,
      PATH: `${bin}${path.delimiter}${baseEnv.PATH}`,
      REAL_GIT_PATH: baseEnv.PATH,
      ...(group === "runtime" && { RUNTIME_VERSION: engineVersion }),
      ARTIFACTS: artifacts,
      FIXTURE: workspace
    }),
    /** @param prefix - Leading command arguments. */
    calls: (...prefix: string[]) =>
      readRecords(path.join(workspace, "commands.ndjson"))
        .map((line) => array(JSON.parse(line)))
        .filter((call) => prefix.every((arg, index) => arg === call[index])),
    /** @param state - Tags by package. */
    setRegistry: (state: Record<string, Record<string, string>>) => {
      writeFileSync(
        path.join(workspace, "registry.json"),
        JSON.stringify(state)
      );
    }
  };
};

/**
 * @param [published] - Packages already visible in the fixture.
 * @returns Tags by package.
 */
const registryState = (
  published = names,
  target = version
): Record<string, Record<string, string>> => {
  const older = "1.8.0-2026.9.9.8";
  return Object.fromEntries(
    [...names, ...engines].map((name) => {
      if (
        engines.includes(name) &&
        target === version &&
        published.length > 0
      ) {
        return [name, { latest: engineVersion, [tools]: engineVersion }];
      }
      return [
        name,
        { latest: older, [tools]: published.includes(name) ? target : older }
      ];
    })
  );
};

await test("only the approved initial alpha can precede a new release", async () => {
  const alpha = "1.8.0-0.alpha.20261216.1";
  const name = "@tlaplus-plugin/mcp";
  await Promise.all(
    [tag, null].flatMap((gitTag) =>
      [alpha, "1.8.0-0.alpha.20261216.2"].map(async (initial) => {
        const tags = { latest: initial };
        const metadata = {
          name,
          "dist-tags": tags,
          versions: { [initial]: { name, version: initial } }
        };
        const { stdout } = await run(
          "jq",
          [
            "-ers",
            "--argjson",
            "manifest",
            JSON.stringify({
              gitTag,
              version: gitTag === null ? engineVersion : version,
              toolsTag: tools
            }),
            "--argjson",
            "pkg",
            JSON.stringify({ name }),
            "--argjson",
            "canonical",
            JSON.stringify(tags),
            "--argjson",
            "before",
            "null",
            "--arg",
            "changed",
            tools,
            "--arg",
            "requirements",
            "publish",
            "-f",
            "scripts/npm-dist-tags.jq"
          ],
          { cwd: repo, env: baseEnv },
          initial === alpha ? 0 : 5,
          `${JSON.stringify(metadata)}\n200\n`
        );
        if (initial === alpha) {
          assert.equal(stdout, "missing\n");
        }
      })
    )
  );
});

await test("validates new package identities and exact runtime pins", async () => {
  const repository = {
    url: "git+https://github.com/ririnto/tlaplus-plugin.git"
  };
  const cases = [
    { name: "@tlaplus-plugin/cli", bin: { tlaplus: "dist/cli.mjs" } },
    { name: "@tlaplus-plugin/mcp", bin: { "tlaplus-mcp": "dist/server.mjs" } }
  ];
  await Promise.all(
    cases.flatMap(({ name, bin: command }) => {
      const pkg = {
        name,
        version,
        repository,
        publishConfig: { access: "public" },
        bin: command,
        dependencies: { [runtime]: engineVersion }
      };
      return [
        [pkg, 0],
        [{ ...pkg, dependencies: { [runtime]: "1.8.1" } }, 4],
        [{ ...pkg, name: "@tlaplus-mcp/tlaplus-mcp" }, 4]
      ].map(async ([candidate, status]) => {
        await run(
          "jq",
          [
            "-ces",
            "--arg",
            "name",
            name,
            "--arg",
            "version",
            version,
            "--slurpfile",
            "matrix",
            ".github/package-matrix.json",
            "-f",
            "scripts/npm-package.jq"
          ],
          { cwd: repo, env: baseEnv },
          Number(status),
          JSON.stringify(candidate)
        );
      });
    })
  );
});

await test("native package checks require the runner's platform", async () => {
  const file = path.join(repo, "scripts/native-runtime.ts");
  const options = { cwd: tmpdir(), env: baseEnv };
  const { stdout } = await run(process.execPath, [file], options);
  assert.deepEqual(JSON.parse(stdout), {
    platform: nativePlatform(),
    node: process.execPath
  });
  await run(process.execPath, [file, nativePlatform()], options);
  const { stderr } = await run(
    process.execPath,
    [file, "wrong-platform"],
    options,
    1
  );
  assert.match(stderr, /does not match wrong-platform/u);
});

await describe("release versions", { concurrency: 2 }, async () => {
  await Promise.all(
    (
      [
        ["2026.11.27.01", ""],
        ["2026.11.27", ""],
        ["2026.11.27-01", ""],
        ["2026.11.27-1.2", ""],
        ["2026.11.27-0", ""],
        ["2026.11.27-1-preview", ""],
        ["2026.11.27-1+build", ""],
        ["2026.11.27-1\n", ""],
        ["0260.1.2-1", ""],
        ["202.1.2-1", ""],
        ["20261.1.2-1", ""],
        ["2026.01.2-1", ""],
        ["2026.12.01-1", ""],
        ["2026.01.02-1", ""],
        ["2026.0.1-1", ""],
        ["2026.1.0-1", ""],
        ["2026.13.1-1", ""],
        ["2026.12.32-1", ""],
        ["2026.4.31-1", ""],
        ["2026.2.29-1", ""],
        ["2100.2.29-1", ""],
        ["2000.2.29-1", "1.8.0-2000.2.29.1\n"],
        ["2024.2.29-99", "1.8.0-2024.2.29.99\n"],
        ["2026.1.2-1", "1.8.0-2026.1.2.1\n"],
        ["2026.1.12-12", "1.8.0-2026.1.12.12\n"],
        ["2026.12.1-1", "1.8.0-2026.12.1.1\n"],
        ["2026.12.31-100", "1.8.0-2026.12.31.100\n"]
      ] as const
    ).map(async ([releaseTag, npmVersion]) => {
      await test(`validates ${JSON.stringify(releaseTag)}`, async () => {
        const { stdout } = await run(
          process.execPath,
          ["scripts/release-version.ts", releaseTag],
          { cwd: repo, env: baseEnv },
          npmVersion === "" ? 1 : 0
        );
        assert.equal(stdout, npmVersion, releaseTag);
      });
    })
  );
});

await describe(
  "npm release",
  {
    concurrency: 2,
    skip:
      process.platform === "win32"
        ? "The release workflow uses a POSIX Bash runner"
        : false
  },
  async () => {
    after(() => {
      rmSync(root, { force: true, recursive: true });
    });
    before(async () => {
      root = realpathSync(mkdtempSync(path.join(tmpdir(), "tlaplus-release-")));
      accessSync(shim, constants.X_OK);
      bin = path.join(root, "bin");
      mkdirSync(bin);
      for (const command of ["npm", "git", "gh", "env", "curl", "sleep"]) {
        symlinkSync(shim, path.join(bin, command));
      }
      await Array.fromAsync(["runtime", "main"], async (group) => {
        const directory = path.join(root, group);
        mkdirSync(path.join(directory, "npm-release"), { recursive: true });
        const runtimeGroup = group === "runtime";
        const files = await finishAll(
          (runtimeGroup ? engines : names).map(async (name, index) => {
            const platform = runtimeGroup
              ? (platforms[index] ?? "linux-x64-gnu")
              : "main";
            const cwd = path.join(root, "sources", name);
            const destination = path.join(directory, `npm-package-${platform}`);
            mkdirSync(cwd, { recursive: true });
            mkdirSync(destination, { recursive: true });
            let metadata;
            if (name === runtime) {
              mkdirSync(path.join(cwd, "dist"));
              for (const command of ["tlc", "sany", "runtime"]) {
                writeFileSync(
                  path.join(cwd, "dist", `${command}.mjs`),
                  "export {};\n",
                  { mode: command === "runtime" ? 0o644 : 0o755 }
                );
              }
              metadata = {
                publishConfig: { access: "public" },
                exports: "./dist/runtime.mjs",
                bin: { tlc: "dist/tlc.mjs", sany: "dist/sany.mjs" },
                optionalDependencies: Object.fromEntries(
                  engines.slice(0, -1).map((pkg) => [pkg, engineVersion])
                )
              };
            } else if (runtimeGroup) {
              metadata = {
                os: [platform.split("-")[0]],
                cpu: [platform.split("-")[1]],
                ...(platform.startsWith("linux-") && {
                  libc: [platform.endsWith("-gnu") ? "glibc" : "musl"]
                })
              };
            } else {
              metadata = {
                publishConfig: { access: "public" },
                bin:
                  name === main
                    ? { "tlaplus-mcp": "dist/server.mjs" }
                    : { tlaplus: "dist/cli.mjs" },
                dependencies: { [runtime]: engineVersion }
              };
            }
            writeFileSync(
              path.join(cwd, "package.json"),
              JSON.stringify({
                name,
                version: runtimeGroup ? engineVersion : version,
                repository: {
                  type: "git",
                  url: "git+https://github.com/ririnto/tlaplus-plugin.git"
                },
                ...metadata
              })
            );
            const [receipt] = array(
              JSON.parse(
                await realNpm(
                  [
                    "pack",
                    "--ignore-scripts",
                    "--json",
                    "--pack-destination",
                    destination
                  ],
                  cwd
                )
              )
            );
            const { filename } = object(receipt);
            assert.ok(typeof filename === "string");
            return path.relative(directory, path.join(destination, filename));
          })
        );
        if (runtimeGroup) {
          const parent = files.at(-1);
          assert.ok(parent !== undefined);
          for (const platform of platforms) {
            if (platform !== "linux-x64-gnu") {
              cpSync(
                path.join(directory, parent),
                path.join(
                  directory,
                  `npm-package-${platform}`,
                  path.basename(parent)
                )
              );
            }
          }
        }
        const result = await runRelease(
          directory,
          group === "runtime"
            ? { ...baseEnv, RUNTIME_VERSION: engineVersion }
            : baseEnv,
          "prepare"
        );
        writeFileSync(
          path.join(directory, "npm-release", "manifest.json"),
          result.stdout
        );
        if (group === "runtime") {
          enginePaths.push(
            ...releaseManifest(result.stdout).packages.map((pkg) => pkg.tarball)
          );
        } else {
          manifest = releaseManifest(result.stdout);
          paths.push(...files);
          cpSync(
            path.join(root, "runtime", "npm-release", "manifest.json"),
            path.join(directory, "runtime.json")
          );
          for (const platform of platforms) {
            cpSync(
              path.join(root, "runtime", `npm-package-${platform}`),
              path.join(directory, `npm-package-${platform}`),
              { recursive: true }
            );
          }
        }
      });
    });

    await test("selects only affected client tarballs from the previous release", async () => {
      const lock = '"esbuild": "esbuild@0.28.2"\n';
      const rootPackage = { name: "tlaplus-plugin", version };
      const both = ["cli", "mcp"];
      await finishAll(
        (
          [
            [{ "apps/mcp/src/launcher.ts": "export {};" }, ["mcp"]],
            [{ "apps/cli/src/command.ts": "export {};" }, ["cli"]],
            [{ "packages/runtime/src/worker.ts": "export {};" }, ["cli"]],
            [{ "packages/runtime/src/sany.ts": "export {};" }, ["cli"]],
            [{ "packages/runtime/src/tlc.ts": "export {};" }, ["cli"]],
            [
              { "apps/mcp/resources/viewer/behavior.html": "<html></html>" },
              ["mcp"]
            ],
            [
              {
                "packages/runtime/src/worker.ts": "export {};",
                "apps/mcp/src/tools.ts": "export {};"
              },
              both
            ],
            [{ "examples/replay/Replay.tla": "VARIABLE index" }, both],
            [{ "scripts/mcp-licenses.ts": "export {};" }, ["mcp"]],
            [{ "apps/mcp/package.json": '{"description":"New"}' }, ["mcp"]],
            [
              {
                "apps/cli/package.json": `{"version":"${version}"}`,
                "bun.lock": `${lock}"version": "${version}"\n`
              },
              ["cli"]
            ],
            [{ "bun.lock": `${lock}"yaml": "yaml@2.10.0"\n` }, []],
            [{ "bun.lock": `${lock}"zod": "zod@4.4.0"\n` }, ["mcp"]],
            [{ "README.md": "Documentation" }, []],
            [
              {
                "skills/tlaplus-from-source/SKILL.md": "Updated upstream skill"
              },
              ["mcp"]
            ],
            [{ "apps/plugin/src/plugin.ts": "export {};" }, ["root"]],
            [{ "apps/plugin/src/plugin-server.ts": "export {};" }, ["root"]],
            [
              {
                "package.json": JSON.stringify({
                  ...rootPackage,
                  workspaces: { catalog: { zod: "^4.4.0" } }
                }),
                "bun.lock": `${lock}"zod": "zod@4.4.0"\n`
              },
              ["mcp"]
            ],
            [
              {
                "package.json": JSON.stringify({
                  ...rootPackage,
                  description: "Publishable metadata"
                })
              },
              ["root"]
            ],
            [{ "scripts/build.ts": "export {};" }, both],
            [{ "bun.lock": '"esbuild": "esbuild@0.29.0"\n' }, both],
            [{ "apps/cli/package.json": '{"description":"New"}' }, ["cli"]]
          ] as const
        ).map(async ([changes, selected]) => {
          const cwd = mkdtempSync(path.join(root, "selection "));
          const options = { cwd, env: { ...baseEnv, HOME: cwd } };
          const git = async (...args: string[]) =>
            await run(
              "git",
              [
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                ...args
              ],
              options
            );
          await git("init");
          mkdirSync(path.join(cwd, "scripts"));
          for (const file of [
            "pom.xml",
            "scripts/release-version.ts",
            "scripts/tla-version.ts"
          ]) {
            cpSync(path.join(repo, file), path.join(cwd, file));
          }
          writeFileSync(path.join(cwd, "bun.lock"), lock);
          writeFileSync(
            path.join(cwd, "package.json"),
            JSON.stringify(rootPackage)
          );
          await git("add", ".");
          await git("commit", "-m", "Initial clients");
          await git("tag", "2026.9.9-8");
          for (const [name, contents] of Object.entries(changes)) {
            mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
            writeFileSync(path.join(cwd, name), contents);
          }
          await git("add", ".");
          await git("commit", "-m", "Change client inputs");
          const tarball = (client: string) =>
            client === "root"
              ? `tlaplus-plugin-${version}.tgz`
              : `tlaplus-plugin-${client}-${version}.tgz`;
          for (const client of [...both, "root"]) {
            const directory = path.join(cwd, "built", `npm-build-${client}`);
            mkdirSync(directory, { recursive: true });
            cpSync(
              path.join(
                root,
                "main",
                "npm-package-main",
                tarball(client === "root" ? "cli" : client)
              ),
              path.join(directory, tarball(client))
            );
          }
          await run(
            "sh",
            [
              path.join(repo, ".github/scripts/select-clients.sh"),
              version,
              "built"
            ],
            options
          );
          assert.deepEqual(
            readdirSync(path.join(cwd, "clients")).toSorted(),
            selected.map(tarball)
          );
        })
      );
    });

    await test("only successful native builds supply the publisher's immutable artifact IDs", async () => {
      const releaseRun = {
        id: 123,
        head_sha: "a".repeat(40),
        head_branch: "2026.12.14-1"
      };
      const jobs = buildJobs(releaseRun.head_sha);
      const artifacts = platforms.map((platform, index) => ({
        name: `npm-package-${platform}`,
        id: index + 1,
        expired: false,
        workflow_run: releaseRun,
        created_at: "2026-12-14T22:25:00Z",
        digest: `sha256:${"b".repeat(64)}`
      }));
      const gate = async (
        builds: typeof jobs,
        uploads = artifacts,
        status = 5,
        event = "workflow_dispatch"
      ) =>
        await run(
          "jq",
          [
            "-ers",
            "--arg",
            "phase",
            "preflight",
            "--arg",
            "event",
            event,
            "--arg",
            "id",
            String(releaseRun.id),
            "--arg",
            "tag",
            releaseRun.head_branch,
            "--arg",
            "commit",
            releaseRun.head_sha,
            "--argjson",
            "attempt",
            "2",
            "--slurpfile",
            "matrix",
            ".github/package-matrix.json",
            "-f",
            ".github/scripts/release-artifacts.jq"
          ],
          { cwd: repo, env: baseEnv },
          status,
          [
            { jobs: builds.slice(0, 4) },
            { jobs: builds.slice(4) },
            { artifacts: uploads, total_count: uploads.length }
          ]
            .map((value) => JSON.stringify(value))
            .join("\n")
        );
      const serverJob = {
        ...jobs[0],
        name: "Build and check release packages / Check the MCP server with the published engine"
      };
      const serverUpload = { ...artifacts[0], name: "npm-package-main" };
      const clientJobs = ["cli", "mcp", "root"].map((client) => ({
        ...serverJob,
        name: `Build and check release packages / Build client (${client})`
      }));
      const clientUploads = ["cli", "mcp", "root"].map((client, index) => ({
        ...artifacts[index + 1],
        name: `npm-build-${client}`
      }));
      const builds = [serverJob, ...clientJobs];
      const uploads = [serverUpload, ...clientUploads];
      const server = await gate(builds, uploads, 0, "push");
      assert.equal(server.stdout, "ids=1,2,3,4\n");
      await gate(jobs, artifacts, 5, "push");
      await gate([serverJob], [serverUpload]);
      await gate(builds, uploads.slice(0, -1), 5, "push");
      await gate(builds.slice(0, -1), uploads, 5, "push");
      await gate(
        [...builds.slice(0, -1), { ...clientJobs[2], conclusion: "cancelled" }],
        uploads,
        5,
        "push"
      );
      const retry = {
        ...jobs[0],
        run_attempt: 2,
        started_at: "2026-12-14T22:40:00Z",
        completed_at: "2026-12-14T23:00:00Z"
      };
      const retried = [
        { ...jobs[0], conclusion: "failure" },
        ...jobs.slice(1),
        retry
      ];
      const replaced = [
        { ...artifacts[0], id: 8, created_at: "2026-12-14T22:55:00Z" },
        ...artifacts.slice(1)
      ];
      const priorManifest = { ...artifacts[0], name: "npm-release", id: 9 };
      const preflight = {
        ...jobs[0],
        name: "Verify release tarballs",
        conclusion: "failure"
      };
      const afterTeardown = await gate(
        [...retried, { ...jobs[1], run_attempt: 2 }],
        [...artifacts, replaced[0]],
        0
      );
      const afterManifest = await gate(
        [...jobs, preflight],
        [...artifacts, priorManifest],
        0
      );
      const [initial, resumed] = await Promise.all([
        gate(jobs, artifacts, 0),
        gate(retried, replaced, 0)
      ]);
      const unordered = await gate(
        retried,
        [{ ...artifacts[0], id: 99 }, ...replaced],
        0
      );
      assert.equal(afterTeardown.stdout, resumed.stdout);
      assert.equal(afterManifest.stdout, initial.stdout);
      assert.equal(initial.stdout, "ids=1,2,3,4,5,6,7\n");
      assert.equal(resumed.stdout, "ids=8,2,3,4,5,6,7\n");
      assert.equal(unordered.stdout, resumed.stdout);
      await Promise.all(
        [
          gate(jobs.slice(1)),
          gate(jobs, [...artifacts, priorManifest]),
          gate(jobs, [...artifacts, { ...priorManifest, name: "unexpected" }]),
          gate(jobs, [...artifacts, { ...artifacts[0], id: 11 }]),
          gate(retried, [...replaced, { ...replaced[0], id: 12 }]),
          ...["failure", "cancelled", "skipped"].map(
            async (conclusion) =>
              await gate([...jobs, { ...retry, conclusion }], replaced)
          ),
          gate(retried),
          gate(jobs, artifacts.slice(1)),
          gate(jobs, [...artifacts, artifacts[0]]),
          ...[
            { expired: true },
            { digest: "" },
            { workflow_run: { ...releaseRun, id: 124 } },
            { workflow_run: { ...releaseRun, head_sha: "other" } }
          ].map(
            async (change) =>
              await gate(jobs, [
                { ...artifacts[0], ...change },
                ...artifacts.slice(1)
              ])
          )
        ].map(async (result) => {
          const { stdout } = await result;
          assert.equal(stdout, "");
        })
      );
    });

    await test("checks the runtime and seven unclaimed engine versions before building", async () => {
      const { calls, invoke, setRegistry } = scenario("runtime");
      setRegistry(registryState([]));
      await invoke("engine-check", 1, { RUNTIME_VERSION: "" });
      await invoke("engine-check", 1, { RUNTIME_VERSION: "1.8.1" });
      await invoke("engine-check", 1, { RELEASE_TAG: tag });
      await invoke("engine-check", 1, { MOVED_TAG: "other" });
      assert.deepEqual(calls("curl"), []);
      await invoke("engine-check");
      assert.equal(calls("curl").length, engines.length);
      await invoke("engine-check", 5, { VERSION_RESPONSE: "{}\n200" });
      await invoke("engine-check", 5, { VERSION_RESPONSE: "{}\n503" });
      assert.deepEqual(calls("npm"), []);
    });

    await test("publishes the dated main package only after verifying all seven engines", async () => {
      const { calls, invoke, setRegistry } = scenario("main");
      const state = registryState(engines, engineVersion);
      for (const name of engines) {
        state[name].latest = engineVersion;
      }
      setRegistry(state);
      await invoke("publish", 5, { WRONG_SOURCE: engines[0] });
      assert.deepEqual(calls("npm", "publish"), []);
      await invoke("publish");
      assert.deepEqual(
        calls("npm", "publish").map((call) => call[2]),
        paths.map((file) => `./${file}`)
      );
      assert.deepEqual(
        calls("npm", "dist-tag", "add").map((call) => call.slice(3, 5)),
        names.map((name) => [`${name}@${version}`, "latest"])
      );
    });

    await test("submits and checks one runtime module without publishing siblings or the aggregator", async () => {
      const { calls, invoke, setRegistry } = scenario("runtime");
      setRegistry(registryState([]));
      await invoke("preflight");
      await invoke("submit", 0, { PACKAGE_NAME: engines[0] });
      await invoke("check-module", 0, { PACKAGE_NAME: engines[0] });
      assert.deepEqual(
        calls("npm", "publish").map((call) => call[2]),
        [`./${enginePaths[0]}`]
      );
      await invoke("submit", 5, { PACKAGE_NAME: runtime });
      assert.equal(calls("npm", "publish").length, 1);
      await invoke("submit", 42, {
        PACKAGE_NAME: engines[1],
        LOST_RECEIPT: engines[1]
      });
      await invoke("submit", 0, { PACKAGE_NAME: engines[1] });
      await invoke("check-module", 0, { PACKAGE_NAME: engines[1] });
      assert.deepEqual(
        calls("npm", "publish").map((call) => call[2]),
        enginePaths.slice(0, 2).map((file) => `./${file}`)
      );
      assert.deepEqual(calls("npm", "dist-tag"), []);
    });

    await test("refuses a malformed npm stage stub before writing", async () => {
      const { calls, invoke, setRegistry } = scenario("runtime");
      setRegistry(registryState([]));
      await invoke("publish", 5, { INVALID_STUB: "1" });
      assert.deepEqual(calls("npm", "publish"), []);
    });

    await test("checks published packages and rejects a different publication run without writing", async () => {
      const { calls, invoke, setRegistry } = scenario();
      setRegistry(registryState());
      await invoke("check-published");
      await invoke("check-published", 5, { PROVENANCE_RUN: "124" });
      assert.deepEqual(
        calls("npm").map((call) => call[1]),
        ["audit", "audit", "audit", "audit"]
      );
      assert.deepEqual(calls("git"), []);
      assert.deepEqual(calls("gh"), []);
    });

    await test("waits for the main attestation before the signature audit", async () => {
      const { calls, invoke, setRegistry, workspace } = scenario();
      setRegistry(registryState());
      writeFileSync(path.join(workspace, "delayed-attestation"), "");
      await invoke("promote");
      assert.equal(calls("sleep").length, 1);
      assert.equal(
        calls("curl").filter((call) =>
          call.includes(
            `https://registry.npmjs.org/-/npm/v1/attestations/@tlaplus-plugin%2fmcp@${version}`
          )
        ).length,
        2
      );
      assert.equal(calls("npm", "audit").length, 2);
      assert.deepEqual(calls("npm", "publish"), []);
      assert.equal(calls("npm", "dist-tag").length, names.length);
    });

    const proof = {
      predicateType: "https://slsa.dev/provenance/v1",
      bundle: { dsseEnvelope: { payload: "e30=" } }
    };
    await Promise.all(
      [
        ["missing", "\n404"],
        ["redirect", "{}\n302"],
        ["unavailable", "{}\n503"],
        ["invalid JSON", "invalid\n200"],
        ["empty", '{"attestations":[]}\n200'],
        [
          "missing payload",
          `${JSON.stringify({ attestations: [{ predicateType: proof.predicateType }] })}\n200`
        ],
        [
          "malformed companion",
          `${JSON.stringify({ attestations: [proof, {}] })}\n200`
        ],
        [
          "duplicate",
          `${JSON.stringify({ attestations: [proof, proof] })}\n200`
        ]
      ].map(async ([problem, response]) => {
        await test(`blocks the audit on ${problem} attestations`, async () => {
          const { calls, invoke, setRegistry } = scenario();
          setRegistry(registryState());
          const { stderr } = await invoke("promote", 1, {
            ATTESTATION_RESPONSE: response
          });
          if (problem === "missing") {
            assert.match(stderr, /timed out/iu);
            assert.ok(calls("sleep").length > 1);
          } else {
            assert.deepEqual(calls("sleep"), []);
          }
          assert.deepEqual(calls("npm", "audit"), []);
          assert.deepEqual(calls("npm", "dist-tag"), []);
          assert.deepEqual(calls("npm", "publish"), []);
        });
      })
    );

    await test("preflight rejects a missing, duplicate, or wrong-identity tarball", async () => {
      const { artifacts, calls, invoke } = scenario("runtime");
      const first = path.join(artifacts, enginePaths[0]);
      const original = readFileSync(first);
      rmSync(first);
      const { stderr: missing } = await invoke("publish", 1);
      assert.match(missing, /Unexpected files|Expected a regular tarball/u);
      writeFileSync(first, original);
      const duplicate = first.replace(engineVersion, "1.0.0");
      writeFileSync(duplicate, original);
      const { stderr: duplicated } = await invoke("publish", 1);
      assert.match(duplicated, /Unexpected files/u);
      rmSync(duplicate);
      writeFileSync(first, readFileSync(path.join(artifacts, enginePaths[1])));
      const { stderr: wrongIdentity } = await invoke("publish", 1);
      assert.ok(wrongIdentity.includes(engines[0]));
      assert.deepEqual(calls("npm", "publish"), []);
    });

    await test("rejects missing or mismatched client tarballs before any write", async () => {
      const { artifacts, calls, invoke } = scenario("main");
      const cliTarball = path.join(artifacts, paths[0]);
      const bytes = readFileSync(cliTarball);
      rmSync(cliTarball);
      const { stderr: missing } = await invoke("publish", 1);
      assert.match(missing, /Release metadata does not match/u);
      writeFileSync(cliTarball, readFileSync(path.join(artifacts, paths[1])));
      const { stderr: identity } = await invoke("publish", 1);
      assert.ok(identity.includes(cli));
      writeFileSync(cliTarball, bytes);
      const cliBuild = path.join(
        artifacts,
        "npm-build-cli",
        path.basename(cliTarball)
      );
      const mcpTarball = path.join(artifacts, paths[1]);
      const mcpBuild = path.join(
        artifacts,
        "npm-build-mcp",
        path.basename(mcpTarball)
      );
      for (const [source, target] of [
        [cliTarball, cliBuild],
        [mcpTarball, mcpBuild]
      ]) {
        mkdirSync(path.dirname(target), { recursive: true });
        cpSync(source, target);
      }
      const prepared = await invoke("prepare");
      writeFileSync(
        path.join(artifacts, "npm-release/manifest.json"),
        prepared.stdout
      );
      rmSync(cliBuild);
      const missingBuild = await invoke("publish", 1);
      assert.match(
        missingBuild.stderr,
        /Expected exactly one cli build tarball/u
      );
      cpSync(cliTarball, cliBuild);
      appendFileSync(cliBuild, Buffer.alloc(1));
      const { stderr: mismatch } = await invoke("publish", 1);
      assert.match(mismatch, /Packaged cli tarball differs from its build/u);
      rmSync(path.dirname(cliBuild), { recursive: true });
      rmSync(path.dirname(mcpBuild), { recursive: true });
      const missingBuilds = await invoke("publish", 1);
      assert.match(missingBuilds.stderr, /Release metadata does not match/u);
      assert.deepEqual(calls("npm"), []);
    });

    await test("verifies both exact pins before publishing the integrated package", async () => {
      await finishAll(
        [[], [cli]].map(async (selected) => {
          const { artifacts, calls, invoke, setRegistry, workspace } =
            scenario();
          const pin = "1.8.0-2026.9.9.8";
          const pinned = names.filter((name) => !selected.includes(name));
          const top = "tlaplus-plugin";
          const builds = (client: string) =>
            path.join(artifacts, `npm-build-${client}`);
          const packed = await finishAll(
            [...names, top].map(async (name) => {
              const client = name === top ? "root" : name.split("/")[1];
              const build = builds(client);
              const source = path.join(workspace, client);
              mkdirSync(build);
              mkdirSync(source);
              const data = {
                name,
                version: pinned.includes(name) ? pin : version,
                repository: {
                  url: "git+https://github.com/ririnto/tlaplus-plugin.git"
                },
                publishConfig: { access: "public" },
                bin:
                  name === main
                    ? { "tlaplus-mcp": "dist/server.mjs" }
                    : {
                        tlaplus:
                          name === top ? "dist/plugin.mjs" : "dist/cli.mjs"
                      },
                dependencies:
                  name === top
                    ? Object.fromEntries(
                        names.map((dependency) => [
                          dependency,
                          selected.includes(dependency) ? version : pin
                        ])
                      )
                    : { [runtime]: engineVersion }
              };
              writeFileSync(
                path.join(source, "package.json"),
                JSON.stringify(data)
              );
              let filename;
              if (selected.includes(name)) {
                filename = path.basename(paths[names.indexOf(name)]);
                cpSync(
                  path.join(artifacts, "npm-package-main", filename),
                  path.join(build, filename)
                );
              } else {
                const result = await realNpm(
                  ["pack", "--ignore-scripts", "--pack-destination", build],
                  source
                );
                filename = result.trim();
              }
              assert.equal(readdirSync(build).length, 1);
              const file = path.join(build, filename);
              const archive = readFileSync(file);
              if (name === top) {
                cpSync(
                  file,
                  path.join(artifacts, "npm-package-main", filename)
                );
              }
              return {
                name,
                tarball: path.relative(artifacts, file),
                integrity: `sha512-${createHash("sha512").update(archive).digest("base64")}`,
                shasum: createHash("sha1").update(archive).digest("hex")
              };
            })
          );
          for (const [index, name] of names.entries()) {
            if (!selected.includes(name)) {
              rmSync(path.join(artifacts, paths[index]));
            }
          }
          writeFileSync(
            path.join(artifacts, "pinned.json"),
            JSON.stringify({
              ...manifest,
              gitTag: "2026.9.9-8",
              version: pin,
              packages: packed.filter(({ name }) => pinned.includes(name))
            })
          );
          const prepared = await invoke("prepare");
          writeFileSync(
            path.join(artifacts, "npm-release/manifest.json"),
            prepared.stdout
          );
          const state = registryState([]);
          for (const engine of engines) {
            state[engine] = { latest: engineVersion, [tools]: engineVersion };
          }
          for (const dependency of pinned) {
            const newer = "1.8.0-2026.9.9.10";
            state[dependency] = { latest: newer, [tools]: newer };
          }
          state[top] = { latest: pin, [tools]: pin };
          setRegistry(state);
          await invoke("publish", 5, { MISSING_PIN: pinned[0] });
          assert.deepEqual(calls("npm", "publish"), []);
          assert.deepEqual(calls("npm", "dist-tag"), []);
          if (selected.length > 0) {
            const { stderr } = await invoke("publish", 1, { WRONG_BYTES: cli });
            assert.match(stderr, /Registry tarball digest mismatch/u);
            assert.deepEqual(
              calls("npm", "publish").map((call) => call[2]),
              [`./${paths[0]}`]
            );
            assert.deepEqual(calls("npm", "dist-tag"), []);
          }
          await invoke("publish");
          await invoke("publish");
          assert.deepEqual(
            calls("npm", "publish").map((call) => call[2]),
            [
              ...selected.map(() => `./${paths[0]}`),
              `./npm-package-main/tlaplus-plugin-${version}.tgz`
            ]
          );
          assert.deepEqual(
            calls("npm", "dist-tag").map((call) => call[3]),
            [...selected, top].map((name) => `${name}@${version}`)
          );
        })
      );
    });

    await test("requires both macOS packages and rejects unexpected archives before any write", async () => {
      const { artifacts, calls, invoke } = scenario("runtime");
      const mac = path.join(artifacts, enginePaths[0]);
      const extra = path.join(artifacts, "npm-package-darwin-x64", "extra.tgz");
      cpSync(mac, extra);
      await invoke("publish", 1);
      rmSync(extra);
      const copy = path.join(
        path.dirname(mac),
        path.basename(paths[names.length - 1])
      );
      cpSync(mac, copy);
      const { stderr } = await invoke("publish", 1);
      assert.match(stderr, /Unexpected files/u);
      rmSync(mac);
      await invoke("publish", 1);
      assert.deepEqual(calls("npm"), []);
    });

    await test("rejects a tarball changed after preflight before publishing", async () => {
      const { artifacts, calls, invoke } = scenario("runtime");
      appendFileSync(path.join(artifacts, enginePaths[0]), Buffer.alloc(1));
      const { stderr } = await invoke("publish", 1);
      assert.match(stderr, /Release metadata does not match/u);
      assert.deepEqual(calls("npm", "publish"), []);
    });

    await test("retries a failed macOS upload without replacing the successful sibling", async () => {
      const { calls, invoke, setRegistry } = scenario("runtime");
      setRegistry(registryState([]));
      await invoke("publish", 42, { FAIL_PUBLISH: engines[1] });
      assert.deepEqual(
        calls("npm", "publish").map((call) => call[2]),
        enginePaths.slice(0, 2).map((file) => `./${file}`)
      );
      assert.deepEqual(calls("npm", "dist-tag"), []);
      await invoke("publish");
      await invoke("publish");
      assert.deepEqual(
        calls("npm", "publish").map((call) => call[2]),
        [enginePaths[0], enginePaths[1], ...enginePaths.slice(1)].map(
          (file) => `./${file}`
        )
      );
      assert.equal(calls("npm", "dist-tag").length, engines.length);
    });

    await test("a bad child signature blocks the parent and latest", async () => {
      const { calls, invoke, setRegistry } = scenario("runtime");
      setRegistry(registryState([]));
      await invoke("publish", 42, { BAD_SIGNATURE: "1" });
      assert.deepEqual(
        calls("npm", "publish").map((call) => call[2]),
        enginePaths.slice(0, -1).map((file) => `./${file}`)
      );
      assert.deepEqual(calls("npm", "dist-tag"), []);
    });

    await test("resumes after a lost response without republishing or repeating a completed alias", async () => {
      const { calls, invoke, setRegistry } = scenario("runtime");
      setRegistry(registryState(engines.slice(0, 2), engineVersion));
      await invoke("publish", 42, { LOST_RECEIPT: engines[2] });
      assert.deepEqual(calls("npm", "dist-tag"), []);
      await invoke("publish", 42, { FAIL_ALIAS: engines[0] });
      await invoke("publish");
      assert.deepEqual(
        calls("npm", "publish").map((call) => call[2]),
        enginePaths.slice(2).map((file) => `./${file}`)
      );
      assert.equal(
        calls(
          "npm",
          "dist-tag",
          "add",
          `${engines[0]}@${engineVersion}`,
          "latest"
        ).length,
        2
      );
      const completed = calls("npm", "dist-tag");
      await invoke("publish");
      assert.deepEqual(calls("npm", "dist-tag"), completed);
    });

    await Promise.all(
      [
        ["latest", "metadata"],
        [tools, "tags"],
        [tools, "metadata"]
      ].map(async ([alias, api]) => {
        await test(`rechecks stale ${api} after writing ${alias} without repeating a write`, async () => {
          const publish = alias === tools;
          const { calls, invoke, setRegistry } = scenario(
            publish ? "runtime" : "main"
          );
          const state = registryState(publish ? [] : names);
          for (const name of publish ? [] : names.slice(1)) {
            state[name][tools] = version;
            state[name].latest = version;
          }
          setRegistry(state);
          await invoke(publish ? "publish" : "promote", 0, {
            READBACK_TAG: alias,
            READBACK_API: api,
            READBACK: "stale"
          });
          assert.ok(calls("sleep").length > 0);
          assert.equal(
            calls("npm", "publish").length,
            publish ? engines.length : 0
          );
          assert.deepEqual(
            calls("npm", "dist-tag", "add").map((call) => call.slice(3, 5)),
            (publish ? engines : names.slice(0, 1)).map((name) => [
              `${name}@${publish ? engineVersion : version}`,
              "latest"
            ])
          );
        });
      })
    );
    await Promise.all(
      (
        [
          ["timeout", "metadata", "latest"],
          ["timeout", "tags", tools],
          ["drift", "tags", "latest"],
          ["foreign", "metadata", tools],
          ["integrity", "metadata", tools]
        ] as const
      ).map(async ([problem, api, alias]) => {
        await test(`stops on ${api} ${problem} after writing ${alias}`, async () => {
          const publish = alias === tools;
          const { calls, invoke, setRegistry } = scenario(
            publish ? "runtime" : "main"
          );
          setRegistry(registryState(publish ? [] : names));
          const { stderr } = await invoke(
            publish ? "publish" : "promote",
            problem === "timeout" ? 1 : 5,
            { READBACK_TAG: alias, READBACK_API: api, READBACK: problem }
          );
          if (problem === "timeout") {
            assert.match(stderr, /timed out/iu);
            assert.ok(calls("sleep").length > 1);
          } else {
            assert.deepEqual(calls("sleep"), []);
          }
          assert.equal(calls("npm", "publish").length, publish ? 1 : 0);
          assert.equal(calls("npm", "dist-tag").length, publish ? 0 : 1);
        });
      })
    );

    await test("refuses unsupported npm, missing identity or a dispatch on a different branch", async () => {
      const { calls, invoke, setRegistry } = scenario("runtime");
      setRegistry(registryState());
      await invoke("publish", 1, { RUNTIME_VERSION: "" });
      await invoke("publish", 1, { RUNTIME_VERSION: "1.8.1" });
      await invoke("publish", 1, { FIXTURE_NPM_VERSION: "11.20.0" });
      await invoke("promote", 1, { ACTIONS_ID_TOKEN_REQUEST_TOKEN: "" });
      await invoke("promote", 1, { GITHUB_REF: "refs/heads/topic" });
      await invoke("promote", 1, { GITHUB_EVENT_NAME: "push" });
      await invoke("promote", 1, { RELEASE_TAG: "2026.9.9-8" });
      await invoke("publish", 1, { NPM_TOKEN: "unsupported" });
      await invoke("publish", 1, { GITHUB_REF: "refs/heads/topic" });
      assert.deepEqual(calls("npm", "publish"), []);
      assert.deepEqual(calls("npm", "dist-tag"), []);
    });

    await test("an incomplete or contradictory registry read never authorizes a publish", async () => {
      const { calls, invoke, setRegistry } = scenario("runtime");
      setRegistry(registryState([]));
      await invoke("publish", 1, { VERSION_RESPONSE: "{}\n200" });
      await invoke("publish", 1, { VERSION_RESPONSE: "{}\n404" });
      await invoke("publish", 1, { VERSION_RESPONSE: "{}\n503" });
      assert.deepEqual(calls("npm", "publish"), []);
      assert.deepEqual(calls("npm", "dist-tag"), []);
    });

    await test("a mismatched existing publication blocks all missing publishes", async () => {
      const { calls, invoke, setRegistry } = scenario("runtime");
      setRegistry(registryState([engines[0]], engineVersion));
      await invoke("publish", 5, { WRONG_SOURCE: engines[0] });
      assert.deepEqual(calls("npm", "publish"), []);
      assert.deepEqual(calls("npm", "dist-tag"), []);
    });

    await test("a missing package stops recovery without publication", async () => {
      const { calls, invoke, setRegistry } = scenario();
      setRegistry(registryState(names.slice(0, -1)));
      await invoke("promote", 5);
      assert.deepEqual(calls("npm", "publish"), []);
      assert.deepEqual(calls("npm", "dist-tag"), []);
    });

    await Promise.all(
      (
        [
          ["ATTESTATION_URL", "https://example.invalid/proof", 5],
          ["WRONG_INTEGRITY", main, 5],
          ["WRONG_BYTES", main, 1],
          ["WRONG_SOURCE", main, 5],
          ["PROVENANCE_RUN", "124", 5],
          ["SIGNER_REF", "refs/heads/main", 1],
          ["MISSING_PROOF", main, 5],
          ["OTHER_RELEASE", "1.8.0-2026.10.1.1", 5],
          ["MOVED_TAG", "moved", 1],
          ["BAD_SIGNATURE", "1", 42]
        ] as const
      ).map(async ([problem, value, status]) => {
        await test(`blocks consumer tag changes on ${problem}`, async () => {
          const { calls, invoke, setRegistry } = scenario();
          setRegistry(registryState());
          await invoke("promote", status, { [problem]: value });
          assert.deepEqual(calls("npm", "publish"), []);
          assert.deepEqual(calls("npm", "dist-tag"), []);
        });
      })
    );

    await Promise.all(
      [
        ["latest", "1.8.0-2026.9.9.10"],
        [tools, "1.8.0-2026.9.10.1"],
        ["latest", "1.8.0-2026.10.1.1"],
        [tools, "unrecognized"],
        [tools, "1.8.0-2026.9.9.8"]
      ].map(async ([alias, newer]) => {
        await test(`cannot promote over ${alias} at ${newer}`, async () => {
          const { calls, invoke, setRegistry, workspace } = scenario();
          const state = registryState();
          state[main][alias] = newer;
          state[main].latest = alias === tools ? version : newer;
          setRegistry(state);
          await invoke("promote", 5);
          assert.deepEqual(
            JSON.parse(
              readFileSync(path.join(workspace, "registry.json"), "utf-8")
            ),
            state
          );
          assert.deepEqual(calls("npm", "publish"), []);
          assert.deepEqual(calls("npm", "dist-tag"), []);
        });
      })
    );

    await test("checks the original tag push, artifact digests and release manifest", async () => {
      const { artifacts, calls, invoke, workspace } = scenario();
      /**
       * @param name - Source artifact directory.
       * @param id - Workflow artifact identifier.
       */
      const archive = async (name: string, id: number) => {
        const file = path.join(workspace, `${id}.zip`);
        const cwd = path.join(artifacts, name);
        await run("zip", ["-q", file, ...readdirSync(cwd)], {
          cwd,
          env: baseEnv
        });
        return {
          name,
          id,
          expired: false,
          created_at: "2026-12-14T22:25:00Z",
          digest: `sha256:${createHash("sha256")
            .update(readFileSync(file))
            .digest("hex")}`,
          workflow_run: {
            id: 123,
            head_sha: manifest.commit,
            head_branch: tag
          }
        };
      };
      const archives = await Promise.all(
        readdirSync(artifacts, { withFileTypes: true })
          .filter((file) =>
            ["npm-package-main", "npm-release"].includes(file.name)
          )
          .map(async ({ name }, index) => await archive(name, index + 2))
      );
      const jobs = [
        {
          ...buildJobs(manifest.commit)[0],
          name: "Build and check release packages / Check the MCP server with the published engine"
        }
      ];
      const preflight = { ...jobs[0], name: "Verify release tarballs" };
      writeFileSync(
        path.join(workspace, "jobs.json"),
        JSON.stringify({
          jobs: [
            ...jobs,
            {
              ...preflight,
              started_at: "2026-12-14T21:00:00Z",
              completed_at: "2026-12-14T21:30:00Z",
              conclusion: "failure"
            },
            { ...preflight, run_attempt: 2 }
          ]
        })
      );
      const previous = {
        ...archives[0],
        id: 1,
        name: "npm-release",
        created_at: "2026-12-14T21:25:00Z"
      };
      const inventory = path.join(workspace, "artifacts.json");
      writeFileSync(
        inventory,
        JSON.stringify({
          total_count: archives.length + 1,
          artifacts: [previous, ...archives]
        })
      );
      await Promise.all(
        Object.entries({
          SOURCE_REPO: "other/repo",
          SOURCE_EVENT: "workflow_dispatch",
          SOURCE_RESULT: "failure",
          SOURCE_WORKFLOW: ".github/workflows/other.yml",
          SOURCE_TAG: "2026.9.9-8",
          MOVED_TAG: "moved"
        }).map(async ([key, value]) => {
          const { stdout } = await invoke("recover", 1, { [key]: value });
          assert.equal(stdout, "");
        })
      );
      assert.deepEqual(
        calls(
          "gh",
          "api",
          "--paginate",
          "repos/ririnto/tlaplus-plugin/actions/runs/123/artifacts?per_page=100"
        ),
        []
      );
      const { stdout } = await invoke("recover");
      assert.deepEqual(JSON.parse(stdout), manifest);
      writeFileSync(
        inventory,
        JSON.stringify({
          total_count: archives.length,
          artifacts: archives.map((entry) => ({
            ...entry,
            digest: `sha256:${"0".repeat(64)}`
          }))
        })
      );
      await invoke("recover", 1);

      const builds = await Promise.all(
        ["cli", "mcp"].map(async (client, index) => {
          const name = `npm-build-${client}`;
          const directory = path.join(artifacts, name);
          mkdirSync(directory);
          cpSync(
            path.join(artifacts, paths[index]),
            path.join(directory, path.basename(paths[index]))
          );
          return await archive(name, index + 8);
        })
      );
      const verified = await invoke("prepare");
      writeFileSync(
        path.join(artifacts, "npm-release/manifest.json"),
        verified.stdout
      );
      const current = [
        ...archives.filter(({ name }) => name === "npm-package-main"),
        ...builds,
        await archive("npm-release", 10)
      ];
      writeFileSync(
        path.join(workspace, "jobs.json"),
        JSON.stringify({
          jobs: [
            ...jobs,
            ...["cli", "mcp"].map((client) => ({
              ...jobs[0],
              name: `Build and check release packages / Build client (${client})`
            })),
            { ...preflight, run_attempt: 2 }
          ]
        })
      );
      writeFileSync(
        inventory,
        JSON.stringify({ total_count: current.length, artifacts: current })
      );
      const recovered = await invoke("recover");
      assert.deepEqual(
        JSON.parse(recovered.stdout),
        JSON.parse(verified.stdout)
      );
      const missing = current.filter(({ name }) => name !== "npm-build-mcp");
      writeFileSync(
        inventory,
        JSON.stringify({ total_count: missing.length, artifacts: missing })
      );
      await invoke("recover", 5);
      assert.deepEqual(calls("npm"), []);
    });

    await test("requires a consumer smoke and an unchanged remote tag before creating the GitHub Release", async () => {
      const { artifacts, calls, invoke, setRegistry } = scenario("main");
      const state = registryState();
      for (const name of names) {
        state[name].latest = version;
        state[name][tools] = state[name].latest;
      }
      setRegistry(state);
      await invoke("release", 42, { FAIL_SMOKE: "1" });
      const smoke = [
        process.execPath,
        "scripts/registry-smoke.ts",
        version,
        tools,
        nativePlatform(),
        "https://registry.npmjs.org",
        "cli,mcp"
      ];
      const smokeCalls = () =>
        calls("env").map((call) => {
          const [, flag, home, smokePath] = call;
          assert.equal(flag, "-i");
          assert.ok(typeof home === "string" && home.startsWith("HOME="));
          assert.notEqual(home, `HOME=${baseEnv.HOME}`);
          assert.ok(!existsSync(home.slice("HOME=".length)));
          assert.equal(smokePath, `PATH=${path.dirname(process.execPath)}`);
          return call.slice(4);
        });
      assert.deepEqual(smokeCalls(), [smoke]);
      assert.deepEqual(calls("gh"), []);
      await invoke("release", 1, { MOVED_TAG: "mismatch" });
      assert.deepEqual(smokeCalls(), [smoke, smoke]);
      assert.deepEqual(calls("gh"), []);
      await invoke("release", 0, { ANNOTATED_TAG: "1" });
      assert.deepEqual(smokeCalls(), [smoke, smoke, smoke]);
      assert.deepEqual(calls("gh", "release", "create"), [
        [
          "gh",
          "release",
          "create",
          tag,
          "--repo",
          "ririnto/tlaplus-plugin",
          "--verify-tag",
          "--generate-notes",
          ...paths.map((file) => path.join(artifacts, file))
        ]
      ]);
    });
  }
);
