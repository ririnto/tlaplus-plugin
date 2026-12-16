/// <reference lib="esnext.array" />

import { execFileSync } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";

import manifest from "../package.json" with { type: "json" };
import { nativePlatform } from "../src/native-platform.ts";
import { prepareTlaLibrary, root, runMaven } from "./jvm.ts";
import { runtimeVersion, tlaVersion } from "./tla-version.ts";

const localGitVariables = new Set(
  execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf-8" })
    .trim()
    .split(/\s+/u)
);
const gitEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !localGitVariables.has(name))
);

/**
 * @param repo Repository name in the TLA+ organization.
 * @param paths Files or directories to check out.
 */
const checkout = (repo: string, paths: readonly string[]) => {
  const cwd = path.join(stage, repo);
  const options = { cwd, env: gitEnvironment };
  execFileSync("git", ["init", "--quiet", cwd], { env: gitEnvironment });
  execFileSync(
    "git",
    [
      "fetch",
      "--quiet",
      "--depth=1",
      `https://github.com/tlaplus/${repo}.git`,
      "HEAD"
    ],
    options
  );
  execFileSync(
    "git",
    [
      "-c",
      "core.autocrlf=false",
      "checkout",
      "--quiet",
      "FETCH_HEAD",
      "--",
      ...paths
    ],
    options
  );
  return cwd;
};

const platforms: Record<
  string,
  { os: string[]; cpu: string[]; libc?: string[] } | undefined
> = {
  "darwin-arm64": { os: ["darwin"], cpu: ["arm64"] },
  "darwin-x64": { os: ["darwin"], cpu: ["x64"] },
  "linux-arm64-gnu": { os: ["linux"], cpu: ["arm64"], libc: ["glibc"] },
  "linux-arm64-musl": { os: ["linux"], cpu: ["arm64"], libc: ["musl"] },
  "linux-x64-gnu": { os: ["linux"], cpu: ["x64"], libc: ["glibc"] },
  "linux-x64-musl": { os: ["linux"], cpu: ["x64"], libc: ["musl"] },
  "win32-x64": { os: ["win32"], cpu: ["x64"] }
};
const tlaLicense = await fetch(
  `https://raw.githubusercontent.com/tlaplus/tlaplus/v${tlaVersion}/LICENSE`,
  {
    signal: AbortSignal.timeout(30_000)
  }
);
if (!tlaLicense.ok) {
  throw new Error(
    `TLA+ license download failed with HTTP ${tlaLicense.status}`
  );
}
const licenseText = await tlaLicense.text();
const metadata = {
  version: manifest.version,
  license: manifest.license,
  author: manifest.author,
  repository: manifest.repository,
  engines: manifest.engines
};
const stage = await mkdtemp(path.join(root, ".build-"));
const dist = path.join(stage, "dist");
const runtime = process.argv[2] === "--runtime";
try {
  if (runtime) {
    await prepareTlaLibrary();
    runMaven(["clean", "package", "native:compile-no-fork"]);
    const platform = nativePlatform();
    const platformSpec = platforms[platform];
    if (!platformSpec) {
      throw new Error(`Unsupported platform ${platform}`);
    }
    const executable =
      process.platform === "win32" ? "tlaplus-server.exe" : "tlaplus-server";
    const native = path.join(stage, "native");

    const platformPackage = path.join(stage, "npm/platform");
    await mkdir(native);
    await mkdir(platformPackage, { recursive: true });
    await cp(
      path.join(root, "target", executable),
      path.join(native, executable)
    );
    await chmod(path.join(native, executable), 0o755);
    await cp(
      path.join(root, "target", executable),
      path.join(platformPackage, executable)
    );
    await chmod(path.join(platformPackage, executable), 0o755);
    await writeFile(path.join(platformPackage, "TLA-LICENSE"), licenseText);
    await writeFile(
      path.join(platformPackage, "package.json"),
      `${JSON.stringify(
        {
          name: `${manifest.name}-${platform}`,
          ...metadata,
          version: runtimeVersion,
          description: `Native SANY and TLC engine for ${platform}.`,
          files: [executable, "TLA-LICENSE"],
          ...platformSpec
        },
        null,
        2
      )}\n`
    );
  } else {
    const mainPackage = path.join(stage, "npm/main");
    const skills = checkout("AgentSkills", ["skills", "LICENSE"]);
    const vscode = checkout("vscode-tlaplus", [
      "resources/knowledgebase",
      "LICENSE"
    ]);
    await cp(path.join(skills, "skills"), path.join(stage, "skills"), {
      recursive: true
    });
    await Array.fromAsync(
      await readdir(path.join(stage, "skills"), { withFileTypes: true }),
      async (entry) => {
        if (entry.isDirectory()) {
          await cp(
            path.join(skills, "LICENSE"),
            path.join(stage, "skills", entry.name, "LICENSE")
          );
        }
      }
    );
    await mkdir(dist);
    await cp(
      path.join(vscode, "resources/knowledgebase"),
      path.join(dist, "knowledgebase"),
      {
        recursive: true
      }
    );
    await cp(
      path.join(vscode, "LICENSE"),
      path.join(dist, "knowledgebase/LICENSE")
    );
    await cp(
      path.join(root, "src/main/resources/viewer/behavior.html"),
      path.join(dist, "behavior.html")
    );
    await cp(path.join(stage, "skills"), path.join(dist, "skills"), {
      recursive: true
    });
    await writeFile(path.join(dist, "TLA-LICENSE"), licenseText);
    await build({
      absWorkingDir: root,
      bundle: true,
      entryPoints: ["src/launcher.mts"],
      outfile: path.join(dist, "server.mjs"),
      platform: "node",
      target: "node24",
      format: "esm"
    });
    await chmod(path.join(dist, "server.mjs"), 0o755);
    await cp(dist, path.join(mainPackage, "dist"), { recursive: true });
    await cp(path.join(root, "README.md"), path.join(mainPackage, "README.md"));
    await cp(path.join(root, "LICENSE"), path.join(mainPackage, "LICENSE"));
    await writeFile(
      path.join(mainPackage, "package.json"),
      `${JSON.stringify(
        {
          name: manifest.name,
          ...metadata,
          description: manifest.description,
          bin: manifest.bin,
          files: manifest.files,
          type: manifest.type,
          publishConfig: { access: "public" },
          optionalDependencies: Object.fromEntries(
            Object.keys(platforms).map((target) => [
              `${manifest.name}-${target}`,
              runtimeVersion
            ])
          )
        },
        null,
        2
      )}\n`
    );
  }
  await mkdir(path.join(root, "npm"), { recursive: true });
  await Array.fromAsync(
    runtime ? ["native", "npm/platform"] : ["dist", "skills", "npm/main"],
    async (name) => {
      await rm(path.join(root, name), { recursive: true, force: true });
      await rename(path.join(stage, name), path.join(root, name));
    }
  );
} finally {
  await rm(stage, { recursive: true, force: true });
}
