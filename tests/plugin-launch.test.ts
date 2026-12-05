import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { sync } from "cross-spawn";

import { readManifest } from "../scripts/manifest.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

await test("editor manifests and marketplace catalogs share a valid release version", async () => {
  const files = [
    [".claude-plugin/plugin.json", "root"],
    [".codex-plugin/plugin.json", "root"],
    [".cursor-plugin/plugin.json", "root"],
    [".agents/plugins/marketplace.json", "entry"],
    [".claude-plugin/marketplace.json", "entry"],
    [".cursor-plugin/marketplace.json", "metadata"]
  ] as const;
  const versions = await Promise.all(
    files.map(async ([file, location]) => {
      const { metadata, plugins, version } = await readManifest(
        path.join(root, file)
      );
      if (location === "metadata") {
        assert.ok(
          metadata !== null &&
            typeof metadata === "object" &&
            "version" in metadata,
          file
        );
        return metadata.version;
      }
      if (location === "entry") {
        assert.ok(Array.isArray(plugins), file);
        const entries: unknown[] = plugins;
        const entry = entries.find(
          (plugin) =>
            plugin !== null &&
            typeof plugin === "object" &&
            "name" in plugin &&
            plugin.name === "tlaplus-plugin"
        );
        assert.ok(
          entry !== null && typeof entry === "object" && "version" in entry,
          file
        );
        return entry.version;
      }
      return version;
    })
  );
  const [version] = versions;
  assert.ok(typeof version === "string", files[0][0]);
  for (const [index, actual] of versions.entries()) {
    assert.equal(actual, version, files[index]?.[0]);
  }
  const result = sync(
    process.execPath,
    ["scripts/release-version.ts", version],
    {
      cwd: root,
      encoding: "utf-8"
    }
  );
  assert.equal(result.status, 0, result.stderr);
});

await Promise.all(
  (
    [
      ["claude", `\${CLAUDE_PLUGIN_ROOT}`],
      ["codex", null],
      ["cursor", `\${CURSOR_PLUGIN_ROOT}`]
    ] as const
  ).map(async ([editor, pluginRoot]) => {
    await test(`${editor} launches the MCP command from PATH`, async (context) => {
      const { mcpServers: source } = await readManifest(
        path.join(root, `.${editor}-plugin/plugin.json`)
      );
      const { mcpServers: servers } =
        typeof source === "string"
          ? await readManifest(path.resolve(root, source))
          : { mcpServers: source };
      assert.ok(
        typeof servers === "object" && servers !== null && "tlaplus" in servers
      );
      const server = servers.tlaplus;
      assert.ok(typeof server === "object" && server !== null);
      assert.ok("command" in server && typeof server.command === "string");
      assert.ok("args" in server && Array.isArray(server.args));
      const args: unknown[] = server.args;
      assert.ok(args.every((arg) => typeof arg === "string"));
      if (pluginRoot !== null) {
        assert.deepEqual(args, [`${pluginRoot}/mcp.ts`]);
      }

      const cwd = mkdtempSync(path.join(tmpdir(), "tlaplus editor "));
      context.after(() => {
        rmSync(cwd, { force: true, recursive: true });
      });
      const fixture = path.join(cwd, "probe.cjs");
      writeFileSync(
        fixture,
        "const fs = require('node:fs');\n" +
          "if (fs.realpathSync(process.cwd()) !== __dirname) process.exit(91);\n" +
          "if (process.env.installed !== 'fixture') process.exit(92);\n" +
          "process.stdout.write(JSON.stringify(process.argv.slice(2)) + '\\n');\n" +
          "process.stdout.write(fs.readFileSync(0));\n" +
          "process.stderr.write('fixture stderr\\n');\n" +
          "process.exitCode = 23;\n"
      );

      const bin = path.join(cwd, "bin");
      mkdirSync(bin);
      const windows = process.platform === "win32";
      const environment = {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([name]) =>
              !windows ||
              name.toUpperCase() !== "NODEFAULTCURRENTDIRECTORYINEXEPATH"
          )
        ),
        PATH: bin,
        installed: "fixture"
      };
      if (windows) {
        writeFileSync(path.join(cwd, "npx.cmd"), "");
      }

      for (const name of ["npx", "tlaplus-mcp"]) {
        writeFileSync(
          path.join(bin, windows ? `${name}.cmd` : name),
          windows
            ? `@"${process.execPath}" "${fixture}" ${name} %*\r\n`
            : `#!/bin/sh\nexec "${process.execPath}" "${fixture}" ${name} "$@"\n`,
          { mode: 0o755 }
        );
        const result: SpawnSyncReturns<string> = sync(
          server.command === "node" ? process.execPath : server.command,
          pluginRoot === null
            ? args
            : args.map((arg) => arg.replace(pluginRoot, () => root)),
          {
            cwd,
            encoding: "utf-8",
            env: environment,
            input: "MCP stdin\n",
            timeout: 30_000
          }
        );
        assert.ifError(result.error);
        assert.equal(result.status, 23, result.stderr);
        assert.equal(result.stderr, "fixture stderr\n");
        assert.equal(
          result.stdout,
          `${JSON.stringify(name === "npx" ? ["npx", "-y", "@tlaplus-mcp/tlaplus-mcp"] : [name])}\nMCP stdin\n`
        );
      }
    });
  })
);
