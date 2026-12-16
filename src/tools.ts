import nodePath from "node:path";

import { runTool } from "./runner.ts";

export interface ToolInput {
  file: string;
  config?: string;
  options: string[];
  javaOptions: string[];
  depth: number;
}

export const viewerEnabled = process.env.TLAPLUS_BEHAVIOR_VIEWER === "1";
export const viewerUri = "ui://tlaplus/behavior-viewer";
export const viewerTitle = "TLC Behavior Viewer";

const maxDepth = 2_147_483_647;
const execution = { taskSupport: "forbidden" };
const string = { type: "string" };
const strings = { type: "array", items: string };
const definitions = [
  [
    "sany",
    "tlaplus_mcp_sany_parse",
    "Parse and semantically analyze a TLA+ module with SANY."
  ],
  ["check", "tlaplus_mcp_tlc_check", "Model-check a TLA+ module with TLC."],
  [
    "smoke",
    "tlaplus_mcp_tlc_smoke",
    "Run one bounded random TLC simulation trace (100 steps by default)."
  ],
  [
    "explore",
    "tlaplus_mcp_tlc_explore",
    "Return one bounded random TLC behavior with ordered states and variable values, including the initial state."
  ]
] as const;

const viewerTool = {
  name: "tlaplus_mcp_behavior_viewer",
  title: viewerTitle,
  description: "Open a blank TLC behavior viewer in this thread.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  execution,
  _meta: {
    ui: { resourceUri: viewerUri, visibility: ["app"] },
    "openai/ui": { entrypoints: [{ type: "thread" }] }
  }
};

export const tools = [
  ...definitions.map(([kind, name, description]) => ({
    name,
    description,
    execution,
    inputSchema: {
      type: "object",
      properties: {
        fileName: string,
        ...(kind === "sany"
          ? {}
          : { cfgFile: string, extraOpts: strings, extraJavaOpts: strings }),
        ...(kind === "explore"
          ? {
              behaviorLength: {
                type: "integer",
                exclusiveMinimum: 0,
                maximum: maxDepth
              }
            }
          : {})
      },
      required: ["fileName"],
      $schema: "http://json-schema.org/draft-07/schema#"
    }
  })),
  ...(viewerEnabled ? [viewerTool] : [])
];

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

const valueType = (value: unknown) => {
  if (value === null) {
    return "null";
  }
  return Array.isArray(value) ? "array" : typeof value;
};

const defaultDepth = 100;
const parseInput = (
  definition: (typeof definitions)[number],
  args: Record<string, unknown>
): ToolInput => {
  const [kind, name] = definition;
  const errors: string[] = [];
  const invalidType = (key: string, expected: string, value: unknown) => {
    errors.push(
      `Invalid input: expected ${expected}, received ${valueType(value)} at ${key}`
    );
  };
  const readPath = (key: string, required = false): string | undefined => {
    if (!required && !Object.hasOwn(args, key)) {
      return undefined;
    }
    const value = args[key];
    if (typeof value !== "string") {
      invalidType(key, "string", value);
      return undefined;
    }
    const path = absolutePath(value);
    if (path === undefined) {
      errors.push(`Must be an absolute path at ${key}`);
    }
    return path;
  };
  const readStrings = (key: string) => {
    if (!Object.hasOwn(args, key)) {
      return [];
    }
    const value = args[key];
    if (!Array.isArray(value)) {
      invalidType(key, "array", value);
      return [];
    }
    return value.filter((item: unknown, index): item is string => {
      if (typeof item === "string") {
        return true;
      }
      invalidType(`${key}[${index}]`, "string", item);
      return false;
    });
  };

  const file = readPath("fileName", true);
  const config = kind === "sany" ? undefined : readPath("cfgFile");
  const options = kind === "sany" ? [] : readStrings("extraOpts");
  const javaOptions = kind === "sany" ? [] : readStrings("extraJavaOpts");
  let depth = defaultDepth;
  if (kind === "explore" && Object.hasOwn(args, "behaviorLength")) {
    const value = args.behaviorLength;
    if (typeof value !== "number") {
      invalidType("behaviorLength", "number", value);
    } else if (!Number.isInteger(value)) {
      errors.push(
        "Invalid input: expected int, received number at behaviorLength"
      );
    } else if (value > maxDepth) {
      errors.push(
        `Too big: expected int to be <=${maxDepth} at behaviorLength`
      );
    } else if (value <= 0) {
      errors.push("Too small: expected number to be >0 at behaviorLength");
    } else {
      depth = value;
    }
  }

  if (file === undefined || errors.length > 0) {
    throw new TypeError(
      `MCP error -32602: Input validation error: Invalid arguments for tool ${name}: ${errors.join("\n")}`
    );
  }
  return { file, config, options, javaOptions, depth };
};

const textResult = (text: string, isError: boolean) => ({
  content: [{ type: "text", text }],
  isError
});

export const callTool = async (
  executable: string,
  name: string,
  rawArguments: Record<string, unknown>,
  signal: AbortSignal
) => {
  const args = Object.fromEntries(
    Object.entries(rawArguments).filter(([, value]) => value !== null)
  );
  if (viewerEnabled && name === viewerTool.name) {
    return Object.keys(args).length === 0
      ? { content: [], isError: false }
      : textResult("Open the TLC behavior viewer without arguments.", true);
  }
  const definition = definitions.find(([, toolName]) => toolName === name);
  if (definition === undefined) {
    return textResult(`MCP error -32602: Tool ${name} not found`, true);
  }
  try {
    const result = await runTool(
      executable,
      definition[0],
      parseInput(definition, args),
      signal
    );
    return textResult(JSON.stringify(result), result.failed);
  } catch (error) {
    return textResult(
      error instanceof Error ? error.message : String(error),
      true
    );
  }
};
