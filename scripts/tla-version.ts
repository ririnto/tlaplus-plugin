import { readFileSync } from "node:fs";

const { version } =
  /<tla2tools\.version>\s*(?<version>\d+\.\d+\.\d+)\s*<\/tla2tools\.version>/u.exec(
    readFileSync(new URL("../pom.xml", import.meta.url), "utf-8")
  )?.groups ?? {};
if (version === undefined) {
  throw new Error("Expected a TLA+ tools version in pom.xml");
}
export const tlaVersion = version;

export const tlaDistTag = `tlaplus-${tlaVersion}`;

if (import.meta.main) {
  if (process.argv.length > 2 && process.argv[2] !== tlaVersion) {
    throw new Error(`Expected TLA+ engine ${tlaVersion}`);
  }
  console.log(tlaVersion);
}
