import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import matrix from "../.github/package-matrix.json" with { type: "json" };
import {
  linuxLibc,
  nativePlatform
} from "../packages/runtime/src/native-platform.ts";
import { prepareTlaLibrary, root, runMaven } from "../scripts/jvm.ts";
import { readPackageManifest } from "../scripts/manifest.ts";
import { tlaVersion } from "../scripts/tla-version.ts";
import { checkMcp } from "./installed-mcp.ts";

const npm = path.join(
  path.dirname(process.execPath),
  ...(process.platform === "win32" ? [] : ["..", "lib"]),
  "node_modules",
  "npm",
  "bin",
  "npm-cli.js"
);
const packageName = "@tlaplus-plugin/runtime";

const directory = await mkdtemp(path.join(tmpdir(), "tlaplus-consumer-"));
const consumer = path.join(directory, "consumer project");
const platform = nativePlatform();
try {
  const inputs = process.argv.slice(2);
  const reuse = inputs[0] === "--reuse-runtime";
  if (reuse) {
    inputs.shift();
  }
  let mainTarball: string;
  let cliTarball: string;
  let rootTarball: string | undefined;
  let runtimeTarball: string | undefined;
  let platformTarball: string | undefined;
  if (inputs.length === 0) {
    execFileSync(
      process.execPath,
      [
        "scripts/pack.ts",
        reuse ? "main" : "all",
        "--pack-destination",
        directory
      ],
      { cwd: root, stdio: "inherit" }
    );
    const entries = await readdir(directory);
    const files = entries.filter((name) => name.endsWith(".tgz"));
    assert.equal(files.length, reuse ? 3 : 5);
    const findTarball = (name: string) => {
      const match = files.find((file) => file.startsWith(`${name}-`));
      assert.ok(match !== undefined, `Missing ${name} tarball`);
      return path.join(directory, match);
    };
    mainTarball = findTarball("tlaplus-plugin-mcp");
    cliTarball = findTarball("tlaplus-plugin-cli");
    rootTarball = files.find((file) =>
      /^tlaplus-plugin-\d.*\.tgz$/u.test(file)
    );
    if (rootTarball === undefined) {
      throw new Error("Missing integrated package");
    }
    rootTarball = path.join(directory, rootTarball);
    if (!reuse) {
      runtimeTarball = findTarball("tlaplus-plugin-runtime");
      platformTarball = findTarball(`tlaplus-plugin-runtime.${platform}`);
    }
  } else {
    assert.ok(
      reuse ? inputs.length === 2 || inputs.length === 3 : inputs.length === 4,
      reuse
        ? "Supply MCP and CLI tarballs and optionally the integrated package"
        : "Supply MCP, CLI, runtime and platform tarballs"
    );
    if (reuse) {
      [mainTarball, cliTarball, rootTarball] = inputs.map((input) =>
        path.resolve(input)
      );
    } else {
      [mainTarball, cliTarball, runtimeTarball, platformTarball] = inputs.map(
        (input) => path.resolve(input)
      );
    }
  }
  await mkdir(consumer);
  const bin = path.join(directory, "bin");
  await mkdir(bin);
  const node = path.join(bin, path.basename(process.execPath));
  await copyFile(process.execPath, node);
  if (process.platform !== "win32") {
    await chmod(node, 0o755);
  }
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(?:path|java_home(?:_.*)?|jd(?-i:[Kk])_home|jre_home)$/iu.test(key)
    )
  );
  env.PATH = bin;
  env.npm_config_cache = path.join(directory, "npm-cache");
  const { error } = spawnSync("java", ["-version"], { cwd: consumer, env });
  if (error === undefined || !("code" in error) || error.code !== "ENOENT") {
    throw new Error("Java is available in the consumer environment");
  }
  console.log("Consumer environment has no Java executable or JAVA_HOME");
  if (runtimeTarball !== undefined && platformTarball !== undefined) {
    await copyFile(runtimeTarball, path.join(consumer, "runtime.tgz"));
    await copyFile(platformTarball, path.join(consumer, "platform.tgz"));
  }
  await writeFile(
    path.join(consumer, "package.json"),
    JSON.stringify({
      private: true,
      overrides: reuse
        ? undefined
        : {
            [packageName]: "file:./runtime.tgz",
            [`${packageName}.${platform}`]: "file:./platform.tgz"
          }
    })
  );
  const installArgs = [
    npm,
    "install",
    "--ignore-scripts",
    ...(reuse
      ? ["--registry=https://registry.npmjs.org", "--prefer-online"]
      : ["--offline"]),
    "--no-audit",
    "--no-fund",
    mainTarball,
    cliTarball,
    ...(rootTarball === undefined ? [] : [rootTarball])
  ];
  const install = async (attempt: number): Promise<void> => {
    const result = spawnSync(node, installArgs, {
      cwd: consumer,
      env,
      encoding: "utf-8"
    });
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    assert.ifError(result.error);
    const missingPlatform =
      result.status === 0 &&
      !existsSync(
        path.join(
          consumer,
          `node_modules/${packageName}.${platform}/package.json`
        )
      );
    if (result.status === 0 && !missingPlatform) {
      return;
    }
    if (
      !reuse ||
      attempt >= 2 ||
      (!missingPlatform && !result.stderr.includes("ETARGET"))
    ) {
      throw new Error(
        `npm install failed or omitted the host runtime (status ${result.status})`
      );
    }
    console.log(
      "Retrying npm install after registry metadata propagation delay"
    );
    await rm(path.join(consumer, "node_modules"), {
      recursive: true,
      force: true
    });
    await rm(path.join(consumer, "package-lock.json"), { force: true });
    await delay(5000);
    await install(attempt + 1);
  };
  await install(0);
  const installed = path.join(consumer, "node_modules/@tlaplus-plugin/mcp");
  await access(path.join(installed, "LICENSE"));
  const dist = path.join(installed, "dist");
  await access(path.join(dist, "TLA-LICENSE"));
  const notices = await readFile(
    path.join(dist, "THIRD-PARTY-LICENSES"),
    "utf-8"
  );
  for (const name of [
    "@modelcontextprotocol/server",
    "@modelcontextprotocol/core",
    "@opentelemetry/api",
    "zod"
  ]) {
    assert.ok(notices.includes(name));
  }
  const knowledge = await readdir(path.join(dist, "knowledgebase"), {
    withFileTypes: true
  });
  const knowledgeFiles = knowledge.map((entry) => entry.name).toSorted();
  assert.ok(knowledgeFiles.includes("LICENSE"));
  assert.ok(knowledgeFiles.includes("tlc-config-files.md"));
  assert.ok(
    knowledge.every(
      (entry) =>
        entry.isFile() &&
        (entry.name === "LICENSE" || entry.name.endsWith(".md"))
    )
  );
  await Promise.all(
    [
      "tlaplus-add-variable",
      "tlaplus-from-source",
      "tlaplus-split-action"
    ].flatMap((name) =>
      ["SKILL.md", "LICENSE"].map(async (file) => {
        await access(path.join(dist, "skills", name, file));
      })
    )
  );
  const nativePackage = path.join(
    consumer,
    `node_modules/${packageName}.${platform}`
  );
  await access(path.join(nativePackage, "TLA-LICENSE"));
  const main = await readPackageManifest(path.join(installed, "package.json"));
  const binary = await readPackageManifest(
    path.join(nativePackage, "package.json")
  );
  assert.doesNotMatch(JSON.stringify([main, binary]), /"catalog:/u);
  assert.equal(main.version.split("-")[0], tlaVersion);
  assert.equal(binary.version, tlaVersion);
  const runtime = await readPackageManifest(
    path.join(consumer, `node_modules/${packageName}/package.json`)
  );
  const cli = await readPackageManifest(
    path.join(consumer, "node_modules/@tlaplus-plugin/cli/package.json")
  );
  assert.equal(cli.version, main.version);
  assert.deepEqual(main.dependencies, { [packageName]: tlaVersion });
  assert.deepEqual(cli.dependencies, { [packageName]: tlaVersion });
  assert.equal(runtime.version, tlaVersion);
  assert.deepEqual(runtime.bin, { tlc: "dist/tlc.mjs", sany: "dist/sany.mjs" });
  assert.deepEqual(cli.bin, {
    tlaplus: "dist/cli.mjs",
    tlc: "dist/tlc.mjs",
    sany: "dist/sany.mjs"
  });
  assert.deepEqual(main.bin, { "tlaplus-mcp": "dist/server.mjs" });
  assert.deepEqual(
    runtime.optionalDependencies,
    Object.fromEntries(
      matrix.include.map((target) => [
        `${packageName}.${target.platform}`,
        tlaVersion
      ])
    )
  );
  const libc = linuxLibc();
  if (libc !== null) {
    assert.deepEqual(binary.libc, [libc]);
  }
  console.log("Main knowledgebase entries:", knowledgeFiles.join(", "));
  console.log(
    `npm selected ${packageName}.${platform} as an optional dependency`
  );
  const models = path.join(root, "packages/runtime/src/test/resources/models");
  const model = path.join(models, "Counter.tla");
  const config = path.join(models, "Counter.cfg");
  const events = await checkMcp(
    node,
    path.join(dist, "server.mjs"),
    consumer,
    model,
    main.version
  );
  if (rootTarball !== undefined) {
    const top = await readPackageManifest(
      path.join(consumer, "node_modules/tlaplus-plugin/package.json")
    );
    assert.deepEqual(top.dependencies, {
      "@tlaplus-plugin/cli": cli.version,
      "@tlaplus-plugin/mcp": main.version
    });
    assert.deepEqual(top.bin, {
      tlaplus: "dist/plugin.mjs",
      tlc: "dist/tlc.mjs",
      sany: "dist/sany.mjs",
      "tlaplus-mcp": "dist/server.mjs"
    });
    await checkMcp(
      node,
      path.join(consumer, "node_modules/tlaplus-plugin/dist/server.mjs"),
      consumer,
      model,
      main.version
    );
  }
  const cliEntry = path.join(
    consumer,
    "node_modules/@tlaplus-plugin/cli/dist/cli.mjs"
  );
  const replay = path.join(consumer, "cli replay");
  await cp(path.join(path.dirname(cliEntry), "replay"), replay, {
    recursive: true
  });
  await Array.fromAsync(
    [events.length, events.length - 1, 0],
    async (count) => {
      const rows = events.slice(0, count).map((event) => JSON.stringify(event));
      await writeFile(path.join(replay, "trace.ndjson"), rows.join("\n"));
      const replayed = spawnSync(
        node,
        [cliEntry, "check", path.join(replay, "Responses.tla"), "--json"],
        {
          cwd: consumer,
          env,
          encoding: "utf-8",
          timeout: 120_000
        }
      );
      assert.ifError(replayed.error);
      assert.equal(
        replayed.status,
        count === events.length ? 0 : 10,
        replayed.stderr || replayed.stdout
      );
      assert.partialDeepStrictEqual(JSON.parse(replayed.stdout), {
        failed: count !== events.length,
        truncated: false
      });
    }
  );
  for (const command of ["parse", "check", "smoke", "explore"]) {
    const args = [cliEntry, command, model, "--json"];
    if (command !== "parse") {
      args.push(
        "--config",
        config,
        "--java-option=-Xmx256m",
        "--java-option=-Dtlaplus.consumer=true"
      );
    }
    if (command === "smoke" || command === "explore") {
      args.push("--depth", "3");
    }
    const result = spawnSync(node, args, {
      cwd: consumer,
      env,
      encoding: "utf-8",
      timeout: 120_000
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const execution: unknown = JSON.parse(result.stdout);
    assert.ok(execution !== null && typeof execution === "object");
    assert.ok("failed" in execution && "truncated" in execution);
    assert.equal(execution.failed, false);
    assert.equal(execution.truncated, false);
    if (command === "explore") {
      assert.ok(
        "behavior" in execution && typeof execution.behavior === "string"
      );
      assert.match(execution.behavior, /STATE_1/u);
    }
  }
  for (const [command, options, diagnostic] of [
    [
      "parse",
      ["--java-option=-Xmx256m"],
      /parse does not accept Java options/u
    ],
    [
      "check",
      ["--java-option=--tla-arguments"],
      /--tla-arguments is reserved/u
    ],
    [
      "check",
      ["--java-option=-not-a-real-jvm-option", "--java-option=-Xmx256m"],
      /Unrecognized option.*-not-a-real-jvm-option/u
    ]
  ] as const) {
    const result = spawnSync(node, [cliEntry, command, model, ...options], {
      cwd: consumer,
      env,
      encoding: "utf-8",
      timeout: 120_000
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, diagnostic);
  }
  const invalidModel = path.join(consumer, "Counter.tla");
  const source = await readFile(model, "utf-8");
  await writeFile(invalidModel, source.replace("0..2", "0..1"));
  const invalidCheckArgs = [
    cliEntry,
    "check",
    invalidModel,
    "--config",
    config,
    "--json"
  ];
  const checkOptions = {
    cwd: consumer,
    env,
    encoding: "utf-8",
    timeout: 120_000
  } as const;
  const exhaustive = spawnSync(node, invalidCheckArgs, checkOptions);
  assert.ifError(exhaustive.error);
  assert.equal(exhaustive.status, 12);
  assert.partialDeepStrictEqual(JSON.parse(exhaustive.stdout), {
    exitCode: 12,
    failed: true
  });
  for (const mode of ["-simulate", "-generate"]) {
    const incompleteCheck = spawnSync(
      node,
      [...invalidCheckArgs, "--", mode, "num=1", "-depth", "1"],
      checkOptions
    );
    assert.ifError(incompleteCheck.error);
    assert.equal(incompleteCheck.status, 1);
  }
  const broken = spawnSync(
    node,
    [cliEntry, "parse", path.join(models, "Broken.tla"), "--json"],
    {
      cwd: consumer,
      env,
      encoding: "utf-8",
      timeout: 120_000
    }
  );
  assert.ifError(broken.error);
  assert.notEqual(broken.status, 0);
  const failedExecution: unknown = JSON.parse(broken.stdout);
  assert.ok(
    failedExecution !== null &&
      typeof failedExecution === "object" &&
      "failed" in failedExecution
  );
  assert.equal(failedExecution.failed, true);
  const runtimeDist = path.join(consumer, `node_modules/${packageName}/dist`);
  const help = reuse
    ? []
    : ["-help", "-h"].map(
        (flag) =>
          [
            "tlc",
            [flag],
            /provides the functionalities of model checking/u,
            1,
            ""
          ] as const
      );
  for (const [command, args, output, status, stderr] of [
    [
      "sany",
      [model, path.join(models, "DepthProbe.tla")],
      /Semantic processing of module Counter.*Semantic processing of module DepthProbe/su,
      0
    ],
    ["tlc", ["-config", config, model], /Model checking completed/u, 0],
    ["tlc", ["--json", model], /unrecognized option: --json/u, 1],
    ...help
  ] as const) {
    for (const entry of [
      path.join(runtimeDist, `${command}.mjs`),
      path.join(
        consumer,
        `node_modules/@tlaplus-plugin/cli/dist/${command}.mjs`
      ),
      ...(rootTarball === undefined
        ? []
        : [
            path.join(
              consumer,
              `node_modules/tlaplus-plugin/dist/${command}.mjs`
            )
          ]),
      ...(process.platform === "win32"
        ? []
        : [path.join(consumer, "node_modules/.bin", command)])
    ]) {
      const result = spawnSync(node, [entry, ...args], {
        cwd: consumer,
        env,
        encoding: "utf-8",
        timeout: 120_000
      });
      assert.ifError(result.error);
      assert.equal(result.status, status, result.stderr);
      if (stderr !== undefined) {
        assert.equal(result.stderr, stderr);
      }
      assert.match(result.stdout, output);
    }
  }
  const api = spawnSync(
    node,
    [
      "--input-type=module",
      "-e",
      `
    import { resolveEngine, runTool } from "@tlaplus-plugin/runtime";
    const result = await runTool(resolveEngine(), "sany", {
      file: process.argv[1], options: [], javaOptions: [], depth: 1
    }, new AbortController().signal);
    if (result.failed || !result.stdout.includes("Semantic processing of module Counter")) process.exitCode = 1;
  `,
      model
    ],
    { cwd: consumer, env, encoding: "utf-8", timeout: 120_000 }
  );
  assert.ifError(api.error);
  assert.equal(api.status, 0, api.stderr);
  await prepareTlaLibrary();
  runMaven([
    "test",
    "-Dtest=InstalledPackageIT",
    `-Dconsumer.node=${node}`,
    `-Dconsumer.npm=${npm}`,
    `-Dconsumer.directory=${consumer}`,
    `-Dconsumer.version=${main.version}`,
    `-Dconsumer.platform=${platform}`
  ]);
  const binaryManifest = path.join(nativePackage, "package.json");
  const saved = await readFile(binaryManifest);
  try {
    await writeFile(
      binaryManifest,
      JSON.stringify({ ...binary, version: "0.0.0" })
    );
    const rejected = spawnSync(node, [path.join(dist, "server.mjs")], {
      cwd: consumer,
      env,
      encoding: "utf-8",
      input: "",
      timeout: 15_000
    });
    assert.ifError(rejected.error);
    assert.equal(rejected.status, 1);
    assert.ok(
      rejected.stderr.includes(
        `Expected ${packageName}.${platform}@${tlaVersion}`
      ),
      rejected.stderr
    );
  } finally {
    await writeFile(binaryManifest, saved);
  }
  const output = process.env.TLAPLUS_PACKAGE_OUTPUT;
  if (output !== undefined) {
    await Promise.all(
      (platformTarball === undefined || runtimeTarball === undefined
        ? [mainTarball, cliTarball]
        : [mainTarball, cliTarball, runtimeTarball, platformTarball]
      ).map(async (tarball) => {
        await copyFile(tarball, path.join(output, path.basename(tarball)));
      })
    );
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
