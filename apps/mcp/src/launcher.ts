import { readFileSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { constants } from "node:os";

import { McpServer } from "@modelcontextprotocol/server";
import {
  serveStdio,
  StdioServerTransport
} from "@modelcontextprotocol/server/stdio";

import { resolveEngine } from "#runtime";

import { registerTools, registerViewer } from "./tools.ts";

class ServerTransport extends StdioServerTransport {
  override async close() {
    await super.close();
    process.stdin.destroy();
  }
}

const manifest: unknown = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf-8")
);
if (
  typeof manifest !== "object" ||
  manifest === null ||
  !("version" in manifest) ||
  typeof manifest.version !== "string"
) {
  throw new Error("Expected an MCP package version");
}
const { version } = manifest;
const viewer = new URL("behavior.html", import.meta.url);
const serve = () => {
  const executable = resolveEngine();
  const directory = new URL("knowledgebase/", import.meta.url);
  const articles = readdirSync(directory, { withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name.endsWith(".md")
  );
  const handle = serveStdio(
    () => {
      const server = new McpServer({
        name: "tlaplus-plugin",
        version
      });
      registerTools(server, executable);
      for (const { name } of articles) {
        const uri = `tlaplus://knowledge/${name}`;
        const mimeType = "text/markdown";
        server.registerResource(name, uri, { mimeType }, async () => ({
          contents: [
            {
              uri,
              mimeType,
              text: await readFile(
                new URL(encodeURIComponent(name), directory),
                "utf-8"
              )
            }
          ]
        }));
      }
      if (process.env.TLAPLUS_BEHAVIOR_VIEWER === "1") {
        const uri = "ui://tlaplus/behavior-viewer";
        const title = "TLC Behavior Viewer";
        const mimeType = "text/html;profile=mcp-app";
        server.registerResource(title, uri, { mimeType }, async () => {
          const html = await readFile(viewer, "utf-8");
          const text = html.replace(
            "</body>",
            "<script>connectViewer();</script></body>"
          );
          return { contents: [{ uri, mimeType, text }] };
        });
        registerViewer(server, title, uri);
      }
      return server;
    },
    { transport: new ServerTransport() }
  );
  const stop = (signal: NodeJS.Signals) => {
    process.exitCode = 128 + constants.signals[signal];
    handle.close().catch(console.error);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
};

export const runMcp = (command: string | undefined) => {
  if (command === "--behavior-viewer") {
    process.stdout.write(readFileSync(viewer));
  } else {
    serve();
  }
};
