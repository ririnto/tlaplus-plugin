import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const revision = "2026-07-28";

class ModernTransport extends StdioClientTransport {
  override async send(message: Parameters<StdioClientTransport["send"]>[0]) {
    if ("method" in message && "id" in message) {
      assert.equal(
        message.params?._meta?.["io.modelcontextprotocol/protocolVersion"],
        revision
      );
    }
    await super.send(message);
  }
}

export const checkMcp = async (
  node: string,
  server: string,
  cwd: string,
  model: string,
  version: string
) => {
  const client = new Client(
    { name: "installed-package", version },
    {
      versionNegotiation: { mode: { pin: revision } }
    }
  );
  const transport = new ModernTransport({
    command: node,
    args: [server],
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
    await Promise.all(
      tools.map(async (tool) => {
        assert.deepEqual(tool.inputSchema.required, ["fileName"]);
        assert.equal(tool.outputSchema?.type, "object");
        const invalid = await client.callTool({
          name: tool.name,
          arguments: { fileName: "relative.tla" }
        });
        assert.equal(invalid.isError, true);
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
        cfgFile: path.join(path.dirname(model), "Counter.cfg")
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
  } finally {
    await client.close();
  }
};
