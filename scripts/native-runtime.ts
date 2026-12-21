import { nativePlatform } from "../packages/runtime/src/native-platform.ts";

const platform = nativePlatform();
const expected = process.argv.at(2);
if (expected === undefined) {
  console.log(JSON.stringify({ platform, node: process.execPath }));
} else if (platform !== expected) {
  throw new Error(`Runner platform ${platform} does not match ${expected}`);
}
