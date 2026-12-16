import { readFile, writeFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import path from "node:path";

const server = "@modelcontextprotocol/server";
const packages = [
  server,
  "@modelcontextprotocol/core",
  "@opentelemetry/api",
  "zod"
];
const licenses = await Promise.all(
  packages.map(async (name) => {
    const manifest = findPackageJSON(
      name,
      name === server || name === "zod"
        ? import.meta.url
        : import.meta.resolve(server)
    );
    if (manifest === undefined) {
      throw new Error(`Missing package manifest for ${name}`);
    }
    const license = await readFile(
      path.join(path.dirname(manifest), "LICENSE"),
      "utf-8"
    );
    return `${name}\n\n${license}`;
  })
);
const directories = process.argv.slice(2);
await Promise.all(
  (directories.length === 0 ? ["dist", "npm/main/dist"] : directories).map(
    async (directory) => {
      await writeFile(
        path.join(directory, "THIRD-PARTY-LICENSES"),
        licenses.join("\n")
      );
    }
  )
);
