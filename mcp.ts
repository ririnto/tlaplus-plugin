import type { ChildProcess } from "node:child_process";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

const options = { stdio: "inherit" } as const;
let child: ChildProcess;

if (process.platform === "win32") {
  const { SystemRoot, ComSpec } = process.env;
  if (SystemRoot === undefined) {
    throw new TypeError("SystemRoot is required to locate where.exe");
  }
  const where = path.join(SystemRoot, "System32", "where.exe");
  const installed = spawnSync(where, ["/q", "$PATH:tlaplus-mcp"]).status === 0;
  child = spawn(
    ComSpec ?? "cmd.exe",
    [
      "/d",
      "/s",
      "/c",
      installed ? "tlaplus-mcp" : "npx -y @tlaplus-mcp/tlaplus-mcp"
    ],
    {
      ...options,
      env: installed
        ? { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" }
        : process.env
    }
  );
} else {
  child = spawn(
    "/bin/sh",
    [
      "-c",
      `case "$(command -v tlaplus-mcp)" in
  "")
    exec npx -y @tlaplus-mcp/tlaplus-mcp
    ;;
  *)
    exec tlaplus-mcp
    ;;
esac`
    ],
    options
  );
}

const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
const forward = (signal: NodeJS.Signals) => {
  child.kill(signal);
};
for (const signal of signals) {
  process.on(signal, forward);
}
child.once("error", (error) => {
  console.error(error.message);
});
child.once("close", (code, signal) => {
  for (const name of signals) {
    process.removeListener(name, forward);
  }
  if (signal !== null && process.platform !== "win32") {
    process.kill(process.pid, signal);
  } else {
    process.exitCode = code ?? 1;
  }
});
