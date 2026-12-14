const minimum = (version: string, major: number, minor: number) => {
  const [actualMajor, actualMinor] = version.split(".").map(Number);
  return actualMajor > major || (actualMajor === major && actualMinor >= minor);
};

const { node } = process.versions;
const npm = process.argv[2] ?? "";
console.log("Staging toolchain: Node %s, npm %s", node, npm);
if (!minimum(node, 22, 14) || !minimum(npm, 11, 15)) {
  throw new Error(
    "npm staging requires Node 22.14.0 or later and npm 11.15.0 or later"
  );
}
