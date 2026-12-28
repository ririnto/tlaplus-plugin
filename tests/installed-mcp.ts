import assert from "node:assert/strict";
import { copyFile, cp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  Client,
  PROTOCOL_VERSION_META_KEY
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const revision = "2026-07-28";
const identity = { name: "installed-package", version: "1.0.0" };

class ModernTransport extends StdioClientTransport {
  override async send(message: Parameters<StdioClientTransport["send"]>[0]) {
    if ("method" in message && "id" in message) {
      const meta = message.params?._meta;
      assert.ok(meta);
      assert.equal(meta[PROTOCOL_VERSION_META_KEY], revision);
      assert.deepEqual(meta[CLIENT_INFO_META_KEY], identity);
      assert.deepEqual(meta[CLIENT_CAPABILITIES_META_KEY], {});
    }
    await super.send(message);
  }
}

export const checkMcp = async (
  node: string,
  server: string,
  cwd: string,
  model: string,
  version: string,
  args: string[] = []
) => {
  const client = new Client(identity, {
    capabilities: {},
    versionNegotiation: { mode: { pin: revision } }
  });
  const transport = new ModernTransport({
    command: node,
    args: [server, ...args],
    cwd,
    env: { PATH: path.dirname(node), TLAPLUS_BEHAVIOR_VIEWER: "0" }
  });
  try {
    await client.connect(transport);
    const discovery = await client.discover();
    assert.ok(discovery.supportedVersions.includes(revision));
    assert.equal(client.getServerVersion()?.version, version);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 4);
    const parsed = await client.callTool({
      name: "tlaplus_mcp_sany_parse",
      arguments: { fileName: model }
    });
    assert.equal(parsed.isError, false);
    assert.partialDeepStrictEqual(parsed.structuredContent, {
      exitCode: 0,
      failed: false
    });
    const configName = "Counter.cfg";
    const config = path.join(cwd, configName);
    await copyFile(path.join(path.dirname(model), configName), config);
    const checked = await client.callTool({
      name: "tlaplus_mcp_tlc_check",
      arguments: {
        fileName: model,
        cfgFile: config
      }
    });
    assert.equal(checked.isError, false);
    assert.partialDeepStrictEqual(checked.structuredContent, {
      exitCode: 0,
      failed: false
    });
    await Promise.all(
      tools.map(async (tool) => {
        assert.deepEqual(tool.inputSchema.required, ["fileName"]);
        assert.equal(tool.outputSchema?.type, "object");
        const invalid = await client.callTool({
          name: tool.name,
          arguments: { fileName: "relative.tla" }
        });
        assert.equal(invalid.isError, true);
        if (tool.name !== "tlaplus_mcp_sany_parse") {
          const invalidConfig = await client.callTool({
            name: tool.name,
            arguments: {
              fileName: model,
              cfgFile: configName
            }
          });
          assert.equal(invalidConfig.isError, true);
        }
      })
    );
    const uri = "tlaplus://knowledge/tlc-config-files.md";
    const { contents } = await client.readResource({ uri });
    assert.equal(contents[0].uri, uri);
    await Promise.all(
      [
        "ui://tlaplus/behavior-viewer",
        "tlaplus://knowledge/../package.json",
        "file:///etc/passwd"
      ].map(async (forbidden) => {
        await assert.rejects(client.readResource({ uri: forbidden }));
      })
    );
    const fileName = path.join(cwd, "Counter.tla");
    const source = await readFile(model, "utf-8");
    await writeFile(fileName, source.replace("0..2", "0..1"));
    const result = await client.callTool({
      name: "tlaplus_mcp_tlc_check",
      arguments: {
        fileName,
        cfgFile: config
      }
    });
    assert.equal(result.isError, true);
    assert.partialDeepStrictEqual(result.structuredContent, {
      exitCode: 12,
      failed: true
    });
    assert.match(
      JSON.stringify(result.structuredContent),
      /Invariant TypeOK is violated/u
    );
    await Promise.all(
      ["-simulate", "-generate"].map(async (mode) => {
        const simulation = await client.callTool({
          name: "tlaplus_mcp_tlc_check",
          arguments: {
            fileName,
            cfgFile: config,
            extraOpts: [mode, "num=1", "-depth", "1"]
          }
        });
        assert.equal(simulation.isError, true);
      })
    );
    await writeFile(fileName, source);
    const restored = await client.callTool({
      name: "tlaplus_mcp_tlc_check",
      arguments: { fileName, cfgFile: config }
    });
    const events = [checked, result, restored].map((response, index) => {
      const execution = response.structuredContent;
      assert.ok(
        typeof execution === "object" &&
          execution !== null &&
          "exitCode" in execution &&
          "failed" in execution
      );
      return {
        violation: index === 1,
        isError: response.isError,
        exitCode: execution.exitCode,
        failed: execution.failed
      };
    });
    const replay = path.join(cwd, "replay");
    await cp(
      path.join(cwd, "node_modules/@tlaplus-plugin/mcp/dist/replay"),
      replay,
      {
        recursive: true
      }
    );
    await Array.fromAsync([null, ...events.keys()], async (changed) => {
      const corrupt = changed !== null;
      const trace = events.map((event, index) =>
        JSON.stringify(
          index === changed
            ? { ...event, isError: event.isError === false }
            : event
        )
      );
      await writeFile(path.join(replay, "trace.ndjson"), trace.join("\n"));
      const replayed = await client.callTool({
        name: "tlaplus_mcp_tlc_check",
        arguments: { fileName: path.join(replay, "Responses.tla") }
      });
      assert.equal(replayed.isError, corrupt);
      assert.partialDeepStrictEqual(replayed.structuredContent, {
        exitCode: corrupt ? 12 : 0,
        failed: corrupt,
        truncated: false
      });
    });
    return events;
  } finally {
    await client.close();
  }
};
