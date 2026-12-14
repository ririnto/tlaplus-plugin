import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { execa } from "execa";

import { readManifest, readPackageManifest } from "../scripts/manifest.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

await test("editor plugin manifests and marketplace catalogs share a valid release version", async () => {
  const { version } = await readPackageManifest(
    path.join(root, ".claude-plugin/plugin.json")
  );
  await execa(process.execPath, ["scripts/release-version.ts", version], {
    cwd: root
  });
  await Promise.all(
    [".codex-plugin/plugin.json", ".cursor-plugin/plugin.json"].map(
      async (file) => {
        const manifest = await readManifest(path.join(root, file));
        assert.equal(manifest.version, version, file);
      }
    )
  );
  await Promise.all(
    [".agents/plugins/marketplace.json", ".claude-plugin/marketplace.json"].map(
      async (file) => {
        const { plugins } = await readManifest(path.join(root, file));
        assert.ok(
          Array.isArray(plugins),
          `${file} is missing its plugins list`
        );
        const entries: unknown[] = plugins;
        const plugin = entries.find(
          (entry) =>
            entry !== null &&
            typeof entry === "object" &&
            "name" in entry &&
            entry.name === "tlaplus-plugin"
        );
        assert.partialDeepStrictEqual(plugin, { version }, file);
      }
    )
  );
  const file = ".cursor-plugin/marketplace.json";
  const { metadata } = await readManifest(path.join(root, file));
  assert.partialDeepStrictEqual(metadata, { version }, file);
});

await describe("editor launchers", { concurrency: 2 }, async () => {
  await Promise.all(
    (
      [
        ["claude", `\${CLAUDE_PLUGIN_ROOT}`],
        ["codex", null],
        ["cursor", `\${CURSOR_PLUGIN_ROOT}`]
      ] as const
    ).flatMap(([editor, pluginRoot]) =>
      ["npx", "tlaplus-mcp"].map(async (selected) => {
        await test(`${editor} launches ${selected} from PATH`, async (context) => {
          const { mcpServers: source } = await readManifest(
            path.join(root, `.${editor}-plugin/plugin.json`)
          );
          const { mcpServers: servers } =
            typeof source === "string"
              ? await readManifest(path.resolve(root, source))
              : { mcpServers: source };
          assert.ok(
            typeof servers === "object" &&
              servers !== null &&
              "tlaplus" in servers
          );
          const server = servers.tlaplus;
          assert.ok(typeof server === "object" && server !== null);
          assert.ok("command" in server && typeof server.command === "string");
          assert.ok("args" in server && Array.isArray(server.args));
          const args: unknown[] = server.args;
          assert.ok(args.every((arg) => typeof arg === "string"));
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
          for (const name of selected === "npx"
            ? ["npx"]
            : ["npx", "tlaplus-mcp"]) {
            writeFileSync(
              path.join(bin, windows ? `${name}.cmd` : name),
              windows
                ? `@"${process.execPath}" "${fixture}" ${name} %*\r\n`
                : `#!/bin/sh\nexec "${process.execPath}" "${fixture}" ${name} "$@"\n`,
              { mode: 0o755 }
            );
          }
          const { exitCode, stdout, stderr } = await execa(
            server.command === "node" ? process.execPath : server.command,
            pluginRoot === null
              ? args
              : args.map((arg) => arg.replace(pluginRoot, () => root)),
            {
              cwd,
              extendEnv: false,
              reject: false,
              stripFinalNewline: false,
              env: environment,
              input: "MCP stdin\n",
              timeout: 5000
            }
          );
          assert.equal(exitCode, 23, stderr);
          assert.equal(stderr, "fixture stderr\n");
          assert.equal(
            stdout,
            `${JSON.stringify(selected === "npx" ? ["npx", "-y", "@tlaplus-mcp/tlaplus-mcp"] : [selected])}\nMCP stdin\n`
          );
        });
      })
    )
  );
});
