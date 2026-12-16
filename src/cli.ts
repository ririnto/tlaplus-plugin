#!/usr/bin/env node

import { constants } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { resolveEngine, runTool } from "#runtime";

const usage =
  "Usage: tlaplus <parse|check|smoke|explore> <file> [--config <file>] [--depth <number>] [--json] [-- <TLC options...>]";

const parse = () => {
  const [command, ...args] = process.argv.slice(2);
  if (!(
    command === "parse" ||
    command === "check" ||
    command === "smoke" ||
    command === "explore"
  )) {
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
      depth: { type: "string" }
    }
  });
  if (positionals.length !== 1 || positionals[0] === undefined) {
    throw new Error(usage);
  }
  if (
    command === "parse" &&
    (values.config !== undefined || options.length > 0)
  ) {
    throw new Error("parse does not accept a config or TLC options");
  }
  if (
    (command === "parse" || command === "check") &&
    values.depth !== undefined
  ) {
    throw new Error(`${command} does not accept depth`);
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
    depth,
    json: values.json === true
  } as const;
};

const main = async () => {
  const { command, file, config, options, depth, json } = parse();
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
      { file, config, options, javaOptions: [], depth },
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

try {
  if (process.argv[2] === "--help" || process.argv[2] === "-h") {
    console.log(usage);
  } else {
    await main();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode ??= 1;
}
