import nodePath from "node:path";

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod/v4";

import { runTool } from "#runtime";
import type { Tool } from "#runtime";

const driveRoot = /^(?<root>[A-Za-z]:\\)/u;
const uncRoot = /^(?<prefix>\\\\+(?<host>[^\\]+)\\+(?<share>[^\\]+)(?:\\+|$))/u;
const windowsSeparators = /\\+/u;
const repeatedPosixSeparators = /\/{2,}/gu;
const invalidWindowsName = (name: string) => {
  for (const character of name) {
    if (character < " " || '<>:"|?*'.includes(character)) {
      return true;
    }
  }
  return false;
};

const absoluteWindowsPath = (value: string): string | undefined => {
  let path = value.replaceAll("/", "\\");
  if (value.startsWith("\\\\?\\UNC\\")) {
    path = `\\\\${path.slice(8)}`;
  } else if (value.startsWith("\\\\?\\")) {
    path = path.slice(4);
    if (!driveRoot.test(path)) {
      return undefined;
    }
  }

  let root: string;
  let remainder: string;
  const unc = uncRoot.exec(path)?.groups;
  const drive = driveRoot.exec(path)?.groups?.root;
  if (
    unc?.prefix !== undefined &&
    unc.host !== undefined &&
    unc.share !== undefined
  ) {
    if (invalidWindowsName(unc.host) || invalidWindowsName(unc.share)) {
      return undefined;
    }
    root = `\\\\${unc.host}\\${unc.share}\\`;
    remainder = path.slice(unc.prefix.length);
  } else if (drive !== undefined) {
    root = drive;
    remainder = path.slice(drive.length);
  } else if (path.startsWith("\\") && !path.startsWith("\\\\")) {
    ({ root } = nodePath.win32.parse(process.cwd()));
    remainder = path.slice(1);
  } else {
    return undefined;
  }
  const segments = remainder.split(windowsSeparators).filter(Boolean);
  if (
    segments.some(
      (segment) => segment.endsWith(" ") || invalidWindowsName(segment)
    )
  ) {
    return undefined;
  }
  return root + segments.join("\\");
};

const absolutePath = (value: string): string | undefined => {
  if (value.includes("\0")) {
    return undefined;
  }
  if (process.platform === "win32") {
    return absoluteWindowsPath(value);
  }
  if (!value.startsWith("/") || !value.isWellFormed()) {
    return undefined;
  }
  const path = value.replaceAll(repeatedPosixSeparators, "/");
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
};

const file = z.string().transform((value, context) => {
  const path = absolutePath(value);
  if (path === undefined) {
    context.addIssue({ code: "custom", message: "Must be an absolute path" });
    return z.NEVER;
  }
  return path;
});
const parseInput = z.object({
  fileName: file.describe("Absolute path to the TLA+ module.")
});
const tlcInput = parseInput.extend({
  cfgFile: file
    .nullish()
    .describe("Absolute path to the TLC configuration file."),
  extraOpts: z.array(z.string()).nullish(),
  extraJavaOpts: z.array(z.string()).nullish()
});
const exploreInput = tlcInput.extend({
  behaviorLength: z.int().positive().max(2_147_483_647).nullish()
});
const outputSchema = z.object({
  exitCode: z.int().nullable(),
  signal: z.string().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
  failed: z.boolean(),
  behavior: z.string().optional(),
  behaviorError: z.string().optional()
});

export const registerTools = (server: McpServer, executable: string) => {
  const execute = async (
    tool: Tool,
    input: z.infer<typeof exploreInput>,
    signal: AbortSignal
  ) => {
    const result = await runTool(
      executable,
      tool,
      {
        file: input.fileName,
        config: input.cfgFile ?? undefined,
        javaOptions: input.extraJavaOpts ?? [],
        options: input.extraOpts ?? [],
        depth: input.behaviorLength ?? 100
      },
      signal
    );
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result) }],
      structuredContent: { ...result },
      isError: result.failed
    };
  };
  server.registerTool(
    "tlaplus_mcp_sany_parse",
    {
      description: "Parse and semantically analyze a TLA+ module with SANY.",
      inputSchema: parseInput,
      outputSchema
    },
    async (input, { mcpReq }) => await execute("sany", input, mcpReq.signal)
  );
  server.registerTool(
    "tlaplus_mcp_tlc_check",
    {
      description: "Model-check a TLA+ module with TLC.",
      inputSchema: tlcInput,
      outputSchema
    },
    async (input, { mcpReq }) => await execute("check", input, mcpReq.signal)
  );
  server.registerTool(
    "tlaplus_mcp_tlc_smoke",
    {
      description:
        "Run one bounded random TLC simulation trace (100 steps by default).",
      inputSchema: tlcInput,
      outputSchema
    },
    async (input, { mcpReq }) => await execute("smoke", input, mcpReq.signal)
  );
  server.registerTool(
    "tlaplus_mcp_tlc_explore",
    {
      description:
        "Return one bounded random TLC behavior with ordered states and variable values, including the initial state.",
      inputSchema: exploreInput,
      outputSchema
    },
    async (input, { mcpReq }) => await execute("explore", input, mcpReq.signal)
  );
};

export const registerViewer = (
  server: McpServer,
  title: string,
  uri: string
) => {
  server.registerTool(
    "tlaplus_mcp_behavior_viewer",
    {
      title,
      description: "Open a blank TLC behavior viewer in this thread.",
      inputSchema: z.strictObject({}),
      _meta: {
        ui: { resourceUri: uri, visibility: ["app"] },
        "openai/ui": { entrypoints: [{ type: "thread" }] }
      }
    },
    () => ({ content: [], isError: false })
  );
};
