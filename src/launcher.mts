#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { constants } from "node:os";

import { McpServer } from "@modelcontextprotocol/server";
import {
  serveStdio,
  StdioServerTransport
} from "@modelcontextprotocol/server/stdio";

import { resolveEngine } from "#runtime";

import manifest from "../package.json" with { type: "json" };
import { registerTools, registerViewer } from "./tools.ts";

class ServerTransport extends StdioServerTransport {
  override async close() {
    await super.close();
    process.stdin.destroy();
  }
}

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
        version: manifest.version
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
    void handle.close();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
};

if (process.argv[2] === "--behavior-viewer") {
  process.stdout.write(readFileSync(viewer));
} else {
  serve();
}
