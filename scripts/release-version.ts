import { tlaDistTag, tlaVersion } from "./tla-version.ts";

const tag = process.argv[2] ?? "";
const { date, sequence } =
  /^(?<date>[0-9]{4}\.(?:0[1-9]|1[0-2])\.(?:0[1-9]|[12][0-9]|3[01]))-(?<sequence>[1-9][0-9]*)$/u.exec(
    tag
  )?.groups ?? {};
if (date === undefined || sequence === undefined) {
  throw new Error("Expected a UTC release tag in yyyy.MM.dd-seq format");
}
if (
  new Date(date.replaceAll(".", "-")).getUTCDate() !== Number(date.slice(-2))
) {
  throw new Error("Expected a real UTC calendar date in the release tag");
}
const version = `${tlaVersion}-${date.split(".").map(Number).join(".")}.${sequence}`;
console.log(
  process.argv[3] === "--json"
    ? JSON.stringify({ version, toolsTag: tlaDistTag })
    : version
);
