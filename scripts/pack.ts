import { execFileSync } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile
} from "node:fs/promises";
import path from "node:path";

import { nativePlatform } from "../packages/runtime/src/native-platform.ts";
import { root } from "./jvm.ts";
import { readManifest } from "./manifest.ts";

const [mode = "main", option, output] = process.argv.slice(2);
if (
  !["all", "main", "cli", "mcp", "root", "runtime"].includes(mode) ||
  (option !== undefined &&
    (option !== "--pack-destination" || output === undefined))
) {
  throw new Error(
    "Usage: pack.ts {all|main|cli|mcp|root|runtime} [--pack-destination <directory>]"
  );
}
const destination = path.resolve(output ?? ".");
const run = (command: string, args: string[], cwd: string) =>
  execFileSync(command, args, { cwd, stdio: "inherit" });
const targets = new Map([
  ["cli", ["apps/cli"]],
  ["mcp", ["apps/mcp"]],
  ["root", ["."]],
  ["main", ["apps/cli", "apps/mcp", "."]],
  ["runtime", ["packages/runtime"]]
]);
const clients = mode === "all" ? "main" : mode;
if (clients !== "runtime") {
  run(process.execPath, ["scripts/build.ts", clients], root);
  if (clients === "main" || clients === "mcp") {
    run(process.execPath, ["scripts/mcp-licenses.ts"], root);
  }
}
const directories = targets.get(clients);
if (directories === undefined) {
  throw new Error(`Unknown package target: ${clients}`);
}
if (mode === "all" || mode === "runtime") {
  run(process.execPath, ["scripts/build.ts", "runtime"], root);
  if (mode === "all") {
    directories.push("packages/runtime");
  }
  directories.push(`packages/${nativePlatform()}`);
}

await Promise.all(
  directories.map(async (directory) => {
    const temporary = await mkdtemp(path.join(root, ".build-pack-"));
    try {
      const archive = path.join(temporary, "source.tgz");
      run(
        "bun",
        ["pm", "pack", "--ignore-scripts", "--filename", archive, "--quiet"],
        path.join(root, directory)
      );
      run("tar", ["-xzf", archive], temporary);
      const packed = path.join(temporary, "package");
      const file = path.join(packed, "package.json");
      const manifest = await readManifest(file);
      const fields = new Set([
        "name",
        "version",
        "description",
        "license",
        "author",
        "repository",
        "engines",
        "type",
        "bin",
        "exports",
        "dependencies",
        "optionalDependencies",
        "peerDependencies",
        "peerDependenciesMeta",
        "files",
        "publishConfig",
        "os",
        "cpu",
        "libc"
      ]);
      const exported = Object.fromEntries(
        Object.entries(manifest).filter(([key]) => fields.has(key))
      );
      const json = JSON.stringify(exported, null, 2);
      if (/"(?:workspace:|catalog:|file:|link:)/u.test(json)) {
        throw new Error(`Unresolved package metadata in ${directory}`);
      }
      await writeFile(file, `${json}\n`);
      const members = await readdir(packed);
      if (!members.includes("TLA-LICENSE")) {
        await copyFile(
          path.join(root, "LICENSE"),
          path.join(packed, "LICENSE")
        );
      }
      if (directory.startsWith("apps/")) {
        const replay = path.join(packed, "dist/replay");
        await mkdir(replay);
        await Promise.all(
          ["Replay.tla", "Responses.tla", "Responses.cfg"].map(async (name) => {
            await copyFile(
              path.join(root, "examples/replay", name),
              path.join(replay, name)
            );
          })
        );
        await copyFile(
          path.join(root, "README.md"),
          path.join(packed, "README.md")
        );
      }
      const bins = Object.values(
        typeof exported.bin === "object" && exported.bin !== null
          ? exported.bin
          : {}
      );
      const entries = await readdir(packed, {
        recursive: true,
        withFileTypes: true
      });
      await Promise.all(
        entries.map(async (entry) => {
          const target = path.join(entry.parentPath, entry.name);
          if (!entry.isDirectory()) {
            if (!entry.isFile()) {
              throw new Error(`Unexpected pack entry ${entry.name}`);
            }
            const relative = path
              .relative(packed, target)
              .split(path.sep)
              .join("/");
            await chmod(
              target,
              bins.includes(relative) ||
                /^tlaplus-server(?:\.exe)?$/u.test(relative)
                ? 0o755
                : 0o644
            );
          }
        })
      );
      run(
        "bun",
        [
          "pm",
          "pack",
          "--ignore-scripts",
          "--destination",
          destination,
          "--quiet"
        ],
        packed
      );
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  })
);
