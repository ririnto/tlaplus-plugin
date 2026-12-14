import { tlaDistTag, tlaVersion } from "./tla-version.ts";

const { date, sequence } =
  /^(?<date>[1-9]\d{3}\.[1-9]\d?\.[1-9]\d?)-(?<sequence>[1-9]\d*)$/u.exec(
    process.argv[2] ?? ""
  )?.groups ?? {};
if (date === undefined || sequence === undefined) {
  throw new Error(
    "Expected a UTC release tag in YYYY.M.D-seq format with a positive sequence and no leading zeros"
  );
}
const [year, month, day] = date.split(".").map(Number);
const utc = new Date(Date.UTC(year, month - 1, day));
if (
  utc.getUTCFullYear() !== year ||
  utc.getUTCMonth() !== month - 1 ||
  utc.getUTCDate() !== day
) {
  throw new Error("Expected a real UTC calendar date in the release tag");
}
const version = `${tlaVersion}-${date}.${sequence}`;
console.log(
  process.argv[3] === "--json"
    ? JSON.stringify({ version, toolsTag: tlaDistTag })
    : version
);
