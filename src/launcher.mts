#!/usr/bin/env node

import {
  accessSync,
  constants,
  readFileSync,
  readdirSync,
  lstatSync
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import manifest from "../package.json" with { type: "json" };
import { nativePlatform } from "./native-platform.ts";
import {
  callTool,
  tools,
  viewerEnabled,
  viewerTitle,
  viewerUri
} from "./tools.ts";

const viewer = new URL("behavior.html", import.meta.url);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const matches = (values: unknown, value: string) =>
  Array.isArray(values) && values.length === 1 && values[0] === value;

const resolveEngine = () => {
  const platform = nativePlatform();
  const [runtimeVersion] = manifest.version.split("-");
  const pkg = `${manifest.name}-${platform}`;
  const project: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf-8")
  );
  if (!object(project) || project.name !== manifest.name) {
    throw new Error("Invalid MCP package manifest");
  }
  const local = project.private === true;
  if (
    !local &&
    (!object(project.optionalDependencies) ||
      project.optionalDependencies[pkg] !== runtimeVersion)
  ) {
    throw new Error(`Expected an exact pin for ${pkg}@${runtimeVersion}`);
  }
  const file = local
    ? fileURLToPath(new URL("../npm/platform/package.json", import.meta.url))
    : createRequire(import.meta.url).resolve(`${pkg}/package.json`);
  const runtime: unknown = JSON.parse(readFileSync(file, "utf-8"));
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

const serve = (executable: string) => {
  const directory = new URL("knowledgebase/", import.meta.url);
  const resources = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map(({ name }) => ({
      uri: `tlaplus://knowledge/${name}`,
      name,
      mimeType: "text/markdown"
    }));
  if (viewerEnabled) {
    resources.push({
      uri: viewerUri,
      name: viewerTitle,
      mimeType: "text/html;profile=mcp-app"
    });
  }
  const pending = new Map<string | number, AbortController>();
  const versions = new Set([
    "2024-10-07",
    "2024-11-05",
    "2025-03-26",
    "2025-06-18",
    "2025-11-25"
  ]);
  let protocolVersion = "";
  const invalid = {
    jsonrpc: "2.0",
    id: null,
    error: { code: -32_600, message: "Invalid Request" }
  };
  const request = async (
    id: string | number,
    method: string,
    params: Record<string, unknown>
  ) => {
    const reply = { jsonrpc: "2.0", id };
    switch (method) {
      case "initialize": {
        const requested = params.protocolVersion;
        protocolVersion =
          typeof requested === "string" && versions.has(requested)
            ? requested
            : "2025-11-25";
        return {
          ...reply,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: true },
              resources: { listChanged: true }
            },
            serverInfo: { name: "tlaplus-plugin", version: manifest.version }
          }
        };
      }
      case "ping": {
        return { ...reply, result: {} };
      }
      case "tools/list": {
        return { ...reply, result: { tools } };
      }
      case "resources/list": {
        return { ...reply, result: { resources } };
      }
      case "resources/templates/list": {
        return { ...reply, result: { resourceTemplates: [] } };
      }
      case "resources/read": {
        const { uri } = params;
        const resource = resources.find((item) => item.uri === uri);
        if (!resource) {
          return {
            ...reply,
            error: {
              code: -32_002,
              message: "Resource not found",
              data: { uri }
            }
          };
        }
        const text =
          uri === viewerUri
            ? readFileSync(viewer, "utf-8").replace(
                "</body>",
                "<script>connectViewer();</script></body>"
              )
            : readFileSync(
                new URL(encodeURIComponent(resource.name), directory),
                "utf-8"
              );
        return {
          ...reply,
          result: { contents: [{ uri, mimeType: resource.mimeType, text }] }
        };
      }
      case "tools/call": {
        if (
          typeof params.name !== "string" ||
          (params.arguments !== undefined && !object(params.arguments)) ||
          pending.has(id)
        ) {
          return {
            ...reply,
            error: { code: -32_602, message: "Invalid params" }
          };
        }
        const controller = new AbortController();
        pending.set(id, controller);
        try {
          const result = await callTool(
            executable,
            params.name,
            params.arguments ?? {},
            controller.signal
          );
          return controller.signal.aborted ? undefined : { ...reply, result };
        } finally {
          pending.delete(id);
        }
      }
      default: {
        return {
          ...reply,
          error: { code: -32_601, message: `Method not found: ${method}` }
        };
      }
    }
  };
  const respond = async (value: unknown): Promise<object | undefined> => {
    if (!object(value) || value.jsonrpc !== "2.0") {
      return invalid;
    }
    const { method, id } = value;
    const params = object(value.params) ? value.params : {};
    if (typeof method !== "string") {
      return "result" in value || "error" in value ? undefined : invalid;
    }
    if (!("id" in value)) {
      const { requestId } = params;
      if (
        method === "notifications/cancelled" &&
        (typeof requestId === "string" || typeof requestId === "number")
      ) {
        pending.get(requestId)?.abort();
      }
      return undefined;
    }
    if (typeof id !== "string" && typeof id !== "number") {
      return invalid;
    }
    return await request(id, method, params);
  };
  const frame = async (line: string): Promise<object | undefined> => {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return undefined;
    }
    if (Array.isArray(value)) {
      if (protocolVersion !== "2025-03-26") {
        return undefined;
      }
      if (!value.length) {
        return invalid;
      }
      const replies = await Promise.all(value.map(respond));
      const responses = replies.filter((item) => item !== undefined);
      return responses.length ? responses : undefined;
    }
    return object(value) ? await respond(value) : undefined;
  };
  const shutdown = () => {
    for (const controller of pending.values()) {
      controller.abort();
    }
    process.stdin.destroy();
  };
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(name, shutdown);
  }
  process.stdin.once("close", shutdown);
  process.stdin.once("end", shutdown);
  const send = async (line: string) => {
    try {
      const response = await frame(line);
      if (
        response !== undefined &&
        !process.stdout.write(`${JSON.stringify(response)}\n`) &&
        !process.stdin.isPaused()
      ) {
        process.stdin.pause();
        process.stdout.once("drain", () => {
          process.stdin.resume();
        });
      }
    } catch (error) {
      console.error(error);
      shutdown();
    }
  };
  let pieces: Buffer[] = [];
  let size = 0;
  process.stdin.on("data", (chunk: Buffer) => {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const next = end === -1 ? chunk.length : end + 1;
      size += next - start;
      if (size > 10 * 1024 * 1024) {
        shutdown();
        return;
      }
      pieces.push(chunk.subarray(start, next));
      start = next;
      if (end !== -1) {
        const line = Buffer.concat(pieces, size).toString("utf-8");
        pieces = [];
        size = 0;
        void send(line);
      }
    }
  });
};

if (process.argv[2] === "--behavior-viewer") {
  process.stdout.write(readFileSync(viewer));
} else {
  serve(resolveEngine());
}
