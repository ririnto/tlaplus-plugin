import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import matrix from "../.github/package-matrix.json" with { type: "json" };
import { prepareTlaLibrary, root, runMaven } from "../scripts/jvm.ts";
import { readPackageManifest } from "../scripts/manifest.ts";
import { runtimeVersion, tlaVersion } from "../scripts/tla-version.ts";
import { linuxLibc, nativePlatform } from "../src/native-platform.ts";

const npm = process.env.npm_execpath;
if (npm === undefined || npm.length === 0) {
  throw new Error("Run this check with npm test");
}
const packageName = "@tlaplus-mcp/tlaplus-mcp";

const directory = await mkdtemp(path.join(tmpdir(), "tlaplus-consumer-"));
const consumer = path.join(directory, "consumer project");
const platform = nativePlatform();
try {
  const inputs = process.argv.slice(2);
  const reuse = inputs.length === 1 && inputs[0] === "--reuse-runtime";
  let mainTarball: string;
  let platformTarball: string | undefined;
  if (reuse || inputs.length === 0) {
    execFileSync(
      process.execPath,
      [
        npm,
        "run",
        reuse ? "pack:main" : "pack",
        "--",
        "--pack-destination",
        directory
      ],
      { cwd: root, stdio: "inherit" }
    );
    const entries = await readdir(directory);
    const files = entries.filter((name) => name.endsWith(".tgz"));
    assert.equal(files.length, reuse ? 1 : 2);
    const main = files.find((name) =>
      /^tlaplus-mcp-tlaplus-mcp-[0-9]/u.test(name)
    );
    assert.ok(main !== undefined);
    mainTarball = path.join(directory, main);
    if (!reuse) {
      const runtime = files.find((name) =>
        name.startsWith(`tlaplus-mcp-tlaplus-mcp-${platform}-`)
      );
      assert.ok(runtime !== undefined);
      platformTarball = path.join(directory, runtime);
    }
  } else {
    assert.equal(
      inputs.length,
      2,
      "Supply both the main and platform tarballs"
    );
    mainTarball = path.resolve(inputs[0]);
    platformTarball = path.resolve(inputs[1]);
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
  const { error } = spawnSync("java", ["-version"], { cwd: consumer, env });
  if (error === undefined || !("code" in error) || error.code !== "ENOENT") {
    throw new Error("Java is available in the consumer environment");
  }
  console.log("Consumer environment has no Java executable or JAVA_HOME");
  if (platformTarball !== undefined) {
    await copyFile(platformTarball, path.join(consumer, "platform.tgz"));
  }
  await writeFile(
    path.join(consumer, "package.json"),
    JSON.stringify({
      private: true,
      overrides: reuse
        ? undefined
        : {
            [`${packageName}-${platform}`]: "file:./platform.tgz"
          }
    })
  );
  execFileSync(
    node,
    [
      npm,
      "install",
      "--ignore-scripts",
      ...(reuse ? ["--registry=https://registry.npmjs.org"] : ["--offline"]),
      "--no-audit",
      "--no-fund",
      mainTarball
    ],
    {
      cwd: consumer,
      env,
      stdio: "inherit"
    }
  );
  const installed = path.join(
    consumer,
    "node_modules/@tlaplus-mcp/tlaplus-mcp"
  );
  await access(path.join(installed, "LICENSE"));
  const dist = path.join(installed, "dist");
  await access(path.join(dist, "TLA-LICENSE"));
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
  const nativePackage = path.join(
    consumer,
    `node_modules/${packageName}-${platform}`
  );
  await access(path.join(nativePackage, "TLA-LICENSE"));
  const main = await readPackageManifest(path.join(installed, "package.json"));
  const binary = await readPackageManifest(
    path.join(nativePackage, "package.json")
  );
  assert.doesNotMatch(JSON.stringify([main, binary]), /"catalog:/u);
  assert.equal(main.version.split("-")[0], tlaVersion);
  assert.equal(binary.version, runtimeVersion);
  assert.deepEqual(
    main.optionalDependencies,
    Object.fromEntries(
      matrix.include.map((target) => [
        `${packageName}-${target.platform}`,
        runtimeVersion
      ])
    )
  );
  const libc = linuxLibc();
  if (libc !== null) {
    assert.deepEqual(binary.libc, [libc]);
  }
  console.log("Main knowledgebase entries:", knowledgeFiles.join(", "));
  console.log(
    `npm selected ${packageName}-${platform} as an optional dependency`
  );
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
        `Expected ${packageName}-${platform}@${runtimeVersion}`
      ),
      rejected.stderr
    );
  } finally {
    await writeFile(binaryManifest, saved);
  }
  const output = process.env.TLAPLUS_PACKAGE_OUTPUT;
  if (output !== undefined) {
    await Promise.all(
      (platformTarball === undefined
        ? [mainTarball]
        : [mainTarball, platformTarball]
      ).map(async (tarball) => {
        await copyFile(tarball, path.join(output, path.basename(tarball)));
      })
    );
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
