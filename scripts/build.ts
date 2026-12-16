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
import revisions from "./mcp-resources.json" with { type: "json" };
import { tlaVersion } from "./tla-version.ts";

if (manifest.version.split("-")[0] !== tlaVersion) {
  throw new Error(
    "The main package must target the selected TLA+ tools version"
  );
}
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
const checkout = (repo: keyof typeof revisions, paths: readonly string[]) => {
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
      revisions[repo]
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
const [mode] = process.argv.slice(2);
const cliOnly = mode === "--cli";
const mcpOnly = mode === "--mcp";
const runtime = mode === "--runtime";
const full = mode === undefined;
if (!(cliOnly || mcpOnly || runtime || full)) {
  throw new Error(`Unknown build target: ${mode}`);
}
const tlaLicense = cliOnly
  ? undefined
  : await fetch(
      `https://raw.githubusercontent.com/tlaplus/tlaplus/v${tlaVersion}/LICENSE`,
      {
        signal: AbortSignal.timeout(30_000)
      }
    );
if (tlaLicense !== undefined && !tlaLicense.ok) {
  throw new Error(
    `TLA+ license download failed with HTTP ${tlaLicense.status}`
  );
}
const licenseText = (await tlaLicense?.text()) ?? "";
const metadata = {
  version: manifest.version,
  license: manifest.license,
  author: manifest.author,
  repository: manifest.repository,
  engines: manifest.engines
};
const stage = await mkdtemp(path.join(root, ".build-"));
const dist = path.join(stage, "dist");
try {
  if (runtime) {
    await prepareTlaLibrary();
    runMaven([
      "clean",
      "package",
      "native:compile-no-fork",
      "-Dmaven.test.skip=true"
    ]);
    const platform = nativePlatform();
    const platformSpec = platforms[platform];
    if (!platformSpec) {
      throw new Error(`Unsupported platform ${platform}`);
    }
    const executable =
      process.platform === "win32" ? "tlaplus-server.exe" : "tlaplus-server";
    const platformPackage = path.join(stage, "npm/platform");
    await mkdir(platformPackage, { recursive: true });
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
          name: `@tlaplus-plugin/runtime.${platform}`,
          ...metadata,
          version: tlaVersion,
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
    if (!cliOnly) {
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
    }
    const clientBuild = {
      absWorkingDir: root,
      bundle: true,
      platform: "node" as const,
      target: "node24",
      format: "esm" as const
    };
    if (full) {
      await build({
        ...clientBuild,
        entryPoints: { server: "src/launcher.mts", cli: "src/cli.ts" },
        outdir: dist,
        outExtension: { ".js": ".mjs" }
      });
      await chmod(path.join(dist, "server.mjs"), 0o755);
      await chmod(path.join(dist, "cli.mjs"), 0o755);
    }
    const cliPackage = path.join(stage, "npm/cli");
    const packagedClient = {
      ...clientBuild,
      alias: { "#runtime": "@tlaplus-plugin/runtime" },
      external: ["@tlaplus-plugin/runtime"]
    };
    const clients = [
      ...(cliOnly
        ? []
        : [
            {
              directory: mainPackage,
              entry: "src/launcher.mts",
              output: "server.mjs"
            }
          ]),
      ...(mcpOnly
        ? []
        : [{ directory: cliPackage, entry: "src/cli.ts", output: "cli.mjs" }])
    ];
    await Promise.all(
      clients.map(async ({ directory, entry, output }) => {
        if (directory === mainPackage) {
          await cp(dist, path.join(directory, "dist"), { recursive: true });
          if (full) {
            await rm(path.join(directory, "dist/cli.mjs"));
          }
        }
        const outfile = path.join(directory, "dist", output);
        await build({ ...packagedClient, entryPoints: [entry], outfile });
        await chmod(outfile, 0o755);
      })
    );
    await Promise.all(
      clients.map(async ({ directory }) => {
        await cp(
          path.join(root, "README.md"),
          path.join(directory, "README.md")
        );
        await cp(path.join(root, "LICENSE"), path.join(directory, "LICENSE"));
        const cli = directory === cliPackage;
        await writeFile(
          path.join(directory, "package.json"),
          `${JSON.stringify(
            {
              name: cli ? "@tlaplus-plugin/cli" : manifest.name,
              ...metadata,
              description: manifest.description,
              bin: cli ? { tlaplus: "dist/cli.mjs" } : manifest.bin,
              files: manifest.files,
              type: manifest.type,
              publishConfig: { access: "public" },
              dependencies: { "@tlaplus-plugin/runtime": tlaVersion }
            },
            null,
            2
          )}\n`
        );
      })
    );
  }
  if (runtime || full) {
    const runtimePackage = path.join(stage, "npm/runtime");
    await mkdir(path.join(runtimePackage, "dist"), { recursive: true });
    await build({
      absWorkingDir: root,
      bundle: true,
      entryPoints: ["src/runtime.ts", "src/tlc.ts", "src/sany.ts"],
      splitting: true,
      outdir: path.join(runtimePackage, "dist"),
      outExtension: { ".js": ".mjs" },
      platform: "node",
      target: "node24",
      format: "esm"
    });
    await chmod(path.join(runtimePackage, "dist/tlc.mjs"), 0o755);
    await chmod(path.join(runtimePackage, "dist/sany.mjs"), 0o755);
    await cp(path.join(root, "LICENSE"), path.join(runtimePackage, "LICENSE"));
    await writeFile(
      path.join(runtimePackage, "package.json"),
      `${JSON.stringify(
        {
          name: "@tlaplus-plugin/runtime",
          ...metadata,
          version: tlaVersion,
          description: "Platform runtime for SANY and TLC.",
          type: "module",
          exports: "./dist/runtime.mjs",
          bin: { tlc: "dist/tlc.mjs", sany: "dist/sany.mjs" },
          files: ["dist/"],
          publishConfig: { access: "public" },
          optionalDependencies: Object.fromEntries(
            Object.keys(platforms).map((target) => [
              `@tlaplus-plugin/runtime.${target}`,
              tlaVersion
            ])
          )
        },
        null,
        2
      )}\n`
    );
  }
  await mkdir(path.join(root, "npm"), { recursive: true });
  const outputs = [
    ...(runtime ? ["npm/platform", "npm/runtime"] : []),
    ...(full ? ["dist", "skills", "npm/main", "npm/cli", "npm/runtime"] : []),
    ...(mcpOnly ? ["npm/main"] : []),
    ...(cliOnly ? ["npm/cli"] : [])
  ];
  await Array.fromAsync(outputs, async (name) => {
    await rm(path.join(root, name), { recursive: true, force: true });
    await rename(path.join(stage, name), path.join(root, name));
  });
} finally {
  await rm(stage, { recursive: true, force: true });
}
