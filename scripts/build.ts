import { execFileSync } from "node:child_process";
import {
  chmod,
  copyFile,
  cp,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";

import matrix from "../.github/package-matrix.json" with { type: "json" };
import runtimeManifest from "../packages/runtime/package.json" with { type: "json" };
import { nativePlatform } from "../packages/runtime/src/native-platform.ts";
import { prepareTlaLibrary, root, runMaven } from "./jvm.ts";
import revisions from "./mcp-resources.json" with { type: "json" };
import { tlaVersion } from "./tla-version.ts";

const [mode = "main"] = process.argv.slice(2);
if (!["main", "cli", "mcp", "root", "runtime", "runtime-js"].includes(mode)) {
  throw new Error(`Unknown build target: ${mode}`);
}
if (runtimeManifest.version !== tlaVersion) {
  throw new Error("The runtime package must match the TLA+ Tools version");
}
const stage = await mkdtemp(path.join(root, ".build-"));
const javascript = {
  absWorkingDir: root,
  bundle: true,
  platform: "node" as const,
  target: "node24",
  format: "esm" as const,
  outExtension: { ".js": ".mjs" }
};
const client = {
  ...javascript,
  alias: { "#runtime": "@tlaplus-plugin/runtime" },
  external: ["@tlaplus-plugin/runtime"]
};
const install = async (directory: string, target: string) => {
  const destination = path.join(root, target);
  await rm(destination, { recursive: true, force: true });
  await rename(directory, destination);
};
const license = async () => {
  const response = await fetch(
    `https://raw.githubusercontent.com/tlaplus/tlaplus/v${tlaVersion}/LICENSE`,
    { signal: AbortSignal.timeout(30_000) }
  );
  if (!response.ok) {
    throw new Error(
      `TLA+ license download failed with HTTP ${response.status}`
    );
  }
  return await response.text();
};
const checkout = (repo: keyof typeof revisions, paths: string[]) => {
  const variables = new Set(
    execFileSync("git", ["rev-parse", "--local-env-vars"], {
      encoding: "utf-8"
    })
      .trim()
      .split(/\s+/u)
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !variables.has(name))
  );
  const cwd = path.join(stage, repo);
  execFileSync("git", ["init", "--quiet", cwd], { env });
  execFileSync(
    "git",
    [
      "fetch",
      "--quiet",
      "--depth=1",
      `https://github.com/tlaplus/${repo}.git`,
      revisions[repo]
    ],
    { cwd, env }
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
    { cwd, env }
  );
  return cwd;
};

const buildCli = async () => {
  const outdir = path.join(stage, "cli");
  await build({
    ...client,
    splitting: true,
    outdir,
    entryPoints: {
      cli: "apps/cli/src/bin.ts",
      command: "apps/cli/src/command.ts",
      tlc: "packages/runtime/src/tlc.ts",
      sany: "packages/runtime/src/sany.ts"
    }
  });
  await chmod(path.join(outdir, "cli.mjs"), 0o755);
  await chmod(path.join(outdir, "tlc.mjs"), 0o755);
  await chmod(path.join(outdir, "sany.mjs"), 0o755);
  await install(outdir, "apps/cli/dist");
};

const buildMcp = async () => {
  const outdir = path.join(stage, "mcp");
  const skills = checkout("AgentSkills", ["skills", "LICENSE"]);
  const vscode = checkout("vscode-tlaplus", [
    "resources/knowledgebase",
    "LICENSE"
  ]);
  const knowledgebase = path.join(outdir, "knowledgebase");
  await cp(path.join(vscode, "resources/knowledgebase"), knowledgebase, {
    recursive: true
  });
  await cp(path.join(vscode, "LICENSE"), path.join(knowledgebase, "LICENSE"));
  await cp(path.join(skills, "skills"), path.join(outdir, "skills"), {
    recursive: true
  });
  const skillEntries = await readdir(path.join(outdir, "skills"), {
    withFileTypes: true
  });
  await Promise.all(
    skillEntries
      .filter((entry) => entry.isDirectory())
      .map(async ({ name }) => {
        await cp(
          path.join(skills, "LICENSE"),
          path.join(outdir, "skills", name, "LICENSE")
        );
      })
  );
  await cp(
    path.join(root, "apps/mcp/resources/viewer/behavior.html"),
    path.join(outdir, "behavior.html")
  );
  await writeFile(path.join(outdir, "TLA-LICENSE"), await license());
  await build({
    ...client,
    splitting: true,
    outdir,
    entryPoints: {
      server: "apps/mcp/src/bin.ts"
    }
  });
  await chmod(path.join(outdir, "server.mjs"), 0o755);
  await install(outdir, "apps/mcp/dist");
};

const buildRoot = async () => {
  const outdir = path.join(stage, "root");
  await build({
    ...javascript,
    external: ["@tlaplus-plugin/cli/*", "@tlaplus-plugin/mcp/*"],
    outdir,
    entryPoints: {
      plugin: "apps/plugin/src/plugin.ts",
      tlc: "apps/plugin/src/plugin-tlc.ts",
      sany: "apps/plugin/src/plugin-sany.ts",
      server: "apps/plugin/src/plugin-server.ts"
    }
  });
  await chmod(path.join(outdir, "plugin.mjs"), 0o755);
  await chmod(path.join(outdir, "tlc.mjs"), 0o755);
  await chmod(path.join(outdir, "sany.mjs"), 0o755);
  await chmod(path.join(outdir, "server.mjs"), 0o755);
  await install(outdir, "dist");
};

const buildRuntime = async () => {
  const platform = nativePlatform();
  if (!matrix.include.some((entry) => entry.platform === platform)) {
    throw new Error(`Unsupported platform ${platform}`);
  }
  const directory = path.join(root, "packages", platform);
  const executable =
    process.platform === "win32" ? "tlaplus-server.exe" : "tlaplus-server";
  await prepareTlaLibrary();
  runMaven([
    "clean",
    "package",
    "native:compile-no-fork",
    "-Dmaven.test.skip=true"
  ]);
  await copyFile(
    path.join(root, "target", executable),
    path.join(directory, executable)
  );
  await chmod(path.join(directory, executable), 0o755);
  await writeFile(path.join(directory, "TLA-LICENSE"), await license());
};

const buildRuntimeJs = async () => {
  const outdir = path.join(stage, "runtime");
  await build({
    ...javascript,
    alias: { "#runtime": path.join(root, "packages/runtime/src/runtime.ts") },
    entryPoints: [
      "packages/runtime/src/runtime.ts",
      "packages/runtime/src/tlc.ts",
      "packages/runtime/src/sany.ts"
    ],
    splitting: true,
    outdir
  });
  await chmod(path.join(outdir, "tlc.mjs"), 0o755);
  await chmod(path.join(outdir, "sany.mjs"), 0o755);
  await install(outdir, "packages/runtime/dist");
};

try {
  if (mode === "runtime") {
    await buildRuntime();
    await buildRuntimeJs();
  } else {
    await Promise.all([
      mode === "main" || mode === "runtime-js" ? buildRuntimeJs() : undefined,
      mode === "main" || mode === "cli" ? buildCli() : undefined,
      mode === "main" || mode === "mcp" ? buildMcp() : undefined,
      mode === "main" || mode === "root" ? buildRoot() : undefined
    ]);
  }
} finally {
  await rm(stage, { recursive: true, force: true });
}
