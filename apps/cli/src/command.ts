import { constants } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { resolveEngine, runTool } from "#runtime";

import { launch } from "../../../src/worker.ts";

const usage = `Usage: tlaplus parse <file> [--json]
       tlaplus <check|smoke|explore> <file> [--config <file>] [--depth <number>] [--json] [--java-option=<arg>] [-- <TLC options...>]
       tlaplus tlc [<TLC arguments...>]
       tlaplus sany [<SANY arguments...>]

Use --depth with smoke or explore.
Repeat --java-option for each Java option, e.g. --java-option=-Xmx256m.`;

const parse = () => {
  const [name, ...args] = process.argv.slice(2);
  const command = (["parse", "check", "smoke", "explore"] as const).find(
    (candidate) => candidate === name
  );
  if (command === undefined) {
    throw new Error(usage);
  }
  const separator = args.indexOf("--");
  const options = separator === -1 ? [] : args.slice(separator + 1);
  const { values, positionals } = parseArgs({
    args: separator === -1 ? args : args.slice(0, separator),
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      config: { type: "string" },
      depth: { type: "string" },
      "java-option": { type: "string", multiple: true }
    }
  });
  if (positionals.length !== 1 || positionals[0] === undefined) {
    throw new Error(usage);
  }
  const javaOptions = values["java-option"] ?? [];
  if (command === "parse") {
    if (values.config !== undefined || options.length > 0) {
      throw new Error("parse does not accept a config or TLC options");
    }
    if (javaOptions.length > 0) {
      throw new Error("parse does not accept Java options");
    }
  }
  if (
    (command === "parse" || command === "check") &&
    values.depth !== undefined
  ) {
    throw new Error(`${command} does not accept depth`);
  }
  if (javaOptions.includes("--tla-arguments")) {
    throw new Error("--tla-arguments is reserved and cannot be a Java option");
  }
  const depth = values.depth === undefined ? 100 : Number(values.depth);
  if (!Number.isInteger(depth) || depth < 1 || depth > 2_147_483_647) {
    throw new Error("Depth must be an integer between 1 and 2147483647");
  }
  return {
    command,
    file: path.resolve(positionals[0]),
    config:
      values.config === undefined ? undefined : path.resolve(values.config),
    options,
    javaOptions,
    depth,
    json: values.json === true
  } as const;
};

const main = async () => {
  const { command, file, config, options, javaOptions, depth, json } = parse();
  const controller = new AbortController();
  let interrupted: NodeJS.Signals | undefined;
  const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => {
    const handler = () => {
      interrupted = signal;
      controller.abort();
    };
    process.once(signal, handler);
    return { signal, handler };
  });
  try {
    const result = await runTool(
      resolveEngine(),
      command === "parse" ? "sany" : command,
      { file, config, options, javaOptions, depth },
      controller.signal
    );
    if (json) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      process.stdout.write(result.stdout);
      process.stderr.write(result.stderr);
      if (result.behavior !== undefined) {
        process.stdout.write(result.behavior);
      }
      if (result.behaviorError !== undefined) {
        process.stderr.write(`${result.behaviorError}\n`);
      }
    }
    if (result.failed) {
      process.exitCode =
        result.exitCode === null || result.exitCode === 0 ? 1 : result.exitCode;
    }
  } finally {
    for (const { signal, handler } of handlers) {
      process.removeListener(signal, handler);
    }
    if (interrupted !== undefined) {
      process.exitCode = 128 + constants.signals[interrupted];
    }
  }
};

export const runCli = async () => {
  try {
    const command = process.argv.at(2);
    if (command === "tlc" || command === "sany") {
      process.argv.splice(2, 1);
      launch(command);
    } else if (command === "mcp") {
      try {
        import.meta.resolve("@tlaplus-plugin/mcp/command");
      } catch {
        throw new Error(
          "Install tlaplus-plugin or @tlaplus-plugin/mcp to run the MCP server."
        );
      }
      const { runMcp } = await import("@tlaplus-plugin/mcp/command");
      runMcp(process.argv[3]);
    } else if (command === "--help" || command === "-h") {
      console.log(usage);
    } else {
      await main();
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode ??= 1;
  }
};
