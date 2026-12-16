import { readFileSync } from "node:fs";

import { runtimeVersion } from "../src/runtime-version.ts";

const { version } =
  /<tla2tools\.version>\s*(?<version>\d+\.\d+\.\d+)\s*<\/tla2tools\.version>/u.exec(
    readFileSync(new URL("../pom.xml", import.meta.url), "utf-8")
  )?.groups ?? {};
if (version === undefined) {
  throw new Error("Expected a TLA+ tools version in pom.xml");
}
export const tlaVersion = version;

export const tlaDistTag = `tlaplus-${tlaVersion}`;

if (!runtimeVersion.startsWith(`${tlaVersion}-`)) {
  throw new Error("Runtime version must match TLA+ tools");
}
export { runtimeVersion } from "../src/runtime-version.ts";
