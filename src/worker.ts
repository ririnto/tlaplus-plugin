import { spawn } from "node:child_process";

import { resolveEngine } from "./runtime.ts";

export const launch = (command: "tlc" | "sany") => {
  const worker = spawn(
    resolveEngine(),
    ["--tla-worker", command, "--tla-arguments", ...process.argv.slice(2)],
    { stdio: "inherit", windowsHide: true }
  );
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
  const forward = (signal: NodeJS.Signals) => {
    worker.kill(signal);
  };
  for (const signal of signals) {
    process.on(signal, forward);
  }
  worker.once("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  worker.once("close", (code, signal) => {
    for (const name of signals) {
      process.removeListener(name, forward);
    }
    if (signal !== null && process.platform !== "win32") {
      process.kill(process.pid, signal);
    } else {
      process.exitCode = code ?? 1;
    }
  });
};
