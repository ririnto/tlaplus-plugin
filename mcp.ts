import { spawn } from "node:child_process";

const child =
  process.platform === "win32"
    ? spawn(
        process.env.ComSpec ?? "cmd.exe",
        ["/d", "/s", "/c", "npx -y @tlaplus-plugin/mcp"],
        {
          stdio: "inherit",
          env: { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" }
        }
      )
    : spawn("npx", ["-y", "@tlaplus-plugin/mcp"], {
        detached: true,
        stdio: "inherit"
      });

const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
const forward = (signal: NodeJS.Signals) => {
  if (process.platform === "win32") {
    child.kill(signal);
  } else if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "ESRCH"
      )) {
        throw error;
      }
    }
  }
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
