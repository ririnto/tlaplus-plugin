import { spawn } from "node:child_process";
import { access, mkdtemp, open, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";

export interface ToolInput {
  file: string;
  config?: string;
  options: string[];
  javaOptions: string[];
  depth: number;
}

export type Tool = "sany" | "check" | "smoke" | "explore";

export interface Execution {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  failed: boolean;
  behavior?: string;
  behaviorError?: string;
}

const limit = 2 * 1024 * 1024;
const tracePrefix = "behavior";
const workerTimeout = 120_000;
const workerStopGrace = 2000;
const ownedOption =
  /^--?(?:simulate|modelcheck|workers|depth|metadir|cleanup|recover|help|h)(?:=|$)/u;
const sanyError =
  /\n(?:\*{3}Parse Error\*{3}|Semantic errors[: ]|Fatal errors (?:in|while) |\*{3} Errors:)/iu;

const argumentsFor = (
  tool: Tool,
  input: ToolInput,
  directory: string
): string[] => {
  if (
    tool === "check" &&
    input.options.some(
      (option) => option === "-simulate" || option === "-generate"
    )
  ) {
    throw new Error("Check does not accept simulation options");
  }
  if (tool === "explore") {
    const reserved = input.options.find((option) => ownedOption.test(option));
    if (reserved !== undefined) {
      throw new Error(`Explore owns this option: ${reserved}`);
    }
  }
  const args = [
    "--tla-worker",
    tool === "sany" ? "sany" : "tlc",
    ...input.javaOptions,
    `-Djava.io.tmpdir=${directory}`,
    "--tla-arguments"
  ];
  if (tool === "sany") {
    return [...args, input.file];
  }
  args.push("-metadir", directory, "-workers", "1", "-noGenerateSpecTE");
  if (input.config !== undefined) {
    args.push("-config", input.config);
  }
  if (tool === "smoke" || tool === "explore") {
    args.push(
      "-simulate",
      tool === "smoke"
        ? "num=1"
        : `num=1,file=${path.join(directory, tracePrefix)}`,
      "-depth",
      String(tool === "explore" ? input.depth - 1 : input.depth)
    );
  }
  return [...args, ...input.options, path.basename(input.file)];
};

const capture = (stream: Readable, sany: boolean) => {
  const result = { text: "", truncated: false, diagnostic: false };
  let tail = "\n";
  stream.setEncoding("utf-8").on("data", (chunk: string) => {
    if (sany && !result.diagnostic) {
      const text = tail + chunk;
      result.diagnostic = sanyError.test(text);
      tail = text.slice(-256);
    }
    const remaining = limit - result.text.length;
    result.text += chunk.slice(0, remaining);
    result.truncated ||= chunk.length > remaining;
  });
  return result;
};

const runProcess = async (
  executable: string,
  args: string[],
  cwd: string,
  sany: boolean,
  signal: AbortSignal
): Promise<Execution> => {
  signal.throwIfAborted();
  const worker = spawn(executable, args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  const stdout = capture(worker.stdout, sany);
  const stderr = capture(worker.stderr, sany);
  let error: Error | undefined;
  let forceKill: NodeJS.Timeout | undefined;
  const stop = (reason: Error) => {
    if (error !== undefined) {
      return;
    }
    error = reason;
    if (worker.kill("SIGTERM")) {
      forceKill = setTimeout(() => {
        worker.kill("SIGKILL");
      }, workerStopGrace);
    }
    worker.stdout.destroy();
    worker.stderr.destroy();
  };
  const abort = () => {
    stop(
      signal.reason instanceof Error
        ? signal.reason
        : new Error("The operation was aborted")
    );
  };
  const timeout = setTimeout(() => {
    stop(new Error("The operation was aborted due to timeout"));
  }, workerTimeout);
  const closed =
    Promise.withResolvers<[number | null, NodeJS.Signals | null]>();
  signal.addEventListener("abort", abort, { once: true });
  worker.stdout.once("error", stop);
  worker.stderr.once("error", stop);
  worker.on("error", (cause) => {
    error ??= cause;
  });
  worker.once("close", (code, exitSignal) => {
    closed.resolve([code, exitSignal]);
  });
  const [code, exitSignal] = await closed.promise;
  signal.removeEventListener("abort", abort);
  clearTimeout(timeout);
  clearTimeout(forceKill);
  if (error !== undefined) {
    throw error;
  }
  const killed =
    process.platform !== "win32" && (code === 137 || exitSignal === "SIGKILL");
  return {
    exitCode: killed
      ? null
      : (code ??
        (exitSignal === null ? null : 128 + constants.signals[exitSignal])),
    signal: killed ? "SIGKILL" : null,
    stdout: stdout.text,
    stderr: stderr.text,
    truncated: stdout.truncated || stderr.truncated,
    failed: code !== 0 || stdout.diagnostic || stderr.diagnostic
  };
};

const readBehavior = async (trace: FileHandle): Promise<string> => {
  const stats = await trace.stat();
  if (!stats.isFile() || stats.size < 1 || stats.size > limit) {
    throw new Error(
      "Behavior must be a nonempty regular file of at most 2 MiB"
    );
  }
  const chunks: Buffer[] = [];
  for await (const chunk of trace.createReadStream({
    autoClose: false,
    start: 0,
    end: limit
  })) {
    if (!Buffer.isBuffer(chunk)) {
      throw new TypeError("Expected behavior file bytes");
    }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length < 1 || bytes.length > limit) {
    throw new Error("Behavior is empty or exceeds the 2 MiB response limit");
  }
  return bytes.toString("utf-8");
};

export const runTool = async (
  executable: string,
  tool: Tool,
  input: ToolInput,
  signal: AbortSignal
): Promise<Execution> => {
  signal.throwIfAborted();
  await access(input.file);
  if (input.config !== undefined) {
    await access(input.config);
  }
  const directory = await mkdtemp(path.join(tmpdir(), "tlaplus-plugin-"));
  try {
    const args = argumentsFor(tool, input, directory);
    const cwd = path.dirname(input.file);
    if (tool !== "explore") {
      return await runProcess(executable, args, cwd, tool === "sany", signal);
    }
    await using trace = await open(
      path.join(directory, `${tracePrefix}_0_0`),
      "wx+",
      0o600
    );
    const execution = await runProcess(executable, args, cwd, false, signal);
    if (execution.failed) {
      return execution;
    }
    if (execution.truncated) {
      return {
        ...execution,
        failed: true,
        behaviorError: "Explore output exceeds the response limit"
      };
    }
    try {
      return { ...execution, behavior: await readBehavior(trace) };
    } catch (error) {
      return {
        ...execution,
        failed: true,
        behaviorError: error instanceof Error ? error.message : String(error)
      };
    }
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};
