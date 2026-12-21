import { accessSync, constants, lstatSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { nativePlatform } from "./native-platform.ts";

export { runTool } from "./runner.ts";
export type { Execution, Tool, ToolInput } from "./runner.ts";

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const matches = (values: unknown, value: string) =>
  Array.isArray(values) && values.length === 1 && values[0] === value;

const validatePlatform = (
  runtime: unknown,
  pkg: string,
  runtimeVersion: string,
  platform: string
) => {
  const libc = platform.endsWith("-gnu") ? "glibc" : "musl";
  if (
    !object(runtime) ||
    runtime.name !== pkg ||
    runtime.version !== runtimeVersion ||
    !matches(runtime.os, process.platform) ||
    !matches(runtime.cpu, process.arch) ||
    (process.platform === "linux"
      ? !matches(runtime.libc, libc)
      : runtime.libc !== undefined)
  ) {
    throw new Error(`Expected ${pkg}@${runtimeVersion} for ${platform}`);
  }
};

export const resolveEngine = (): string => {
  const platform = nativePlatform();
  const project: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf-8")
  );
  if (
    !object(project) ||
    typeof project.version !== "string" ||
    (project.name !== "tlaplus-plugin" &&
      project.name !== "@tlaplus-plugin/runtime")
  ) {
    throw new Error("Invalid runtime package manifest");
  }
  const local = project.name === "tlaplus-plugin";
  const runtimeVersion = local
    ? project.version.split("-")[0]
    : project.version;
  const pkg = `@tlaplus-plugin/runtime.${platform}`;
  if (
    !local &&
    (!object(project.optionalDependencies) ||
      project.optionalDependencies[pkg] !== runtimeVersion)
  ) {
    throw new Error(`Expected an exact pin for ${pkg}@${runtimeVersion}`);
  }
  const file = local
    ? fileURLToPath(
        new URL(`../packages/${platform}/package.json`, import.meta.url)
      )
    : createRequire(import.meta.url).resolve(`${pkg}/package.json`);
  const runtime: unknown = JSON.parse(readFileSync(file, "utf-8"));
  validatePlatform(runtime, pkg, runtimeVersion, platform);
  const executable = path.join(
    path.dirname(file),
    process.platform === "win32" ? "tlaplus-server.exe" : "tlaplus-server"
  );
  const info = lstatSync(executable);
  if (!info.isFile() || !info.size) {
    throw new Error(`Invalid engine in ${pkg}`);
  }
  accessSync(executable, constants.X_OK);
  return executable;
};
