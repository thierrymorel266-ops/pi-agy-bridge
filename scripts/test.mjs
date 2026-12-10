import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const testDir = join(root, "test");
const testFiles = readdirSync(testDir)
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => join(testDir, name));

if (testFiles.length === 0) {
  console.log("No test files found.");
  process.exit(0);
}

const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
const args = [];
if (major < 23 || (major === 23 && minor < 6)) {
  args.push("--experimental-strip-types");
}
if (!existsSync(join(root, "node_modules", "@earendil-works", "pi-ai"))) {
  args.push("--import", pathToFileURL(join(root, "scripts", "pi-test-loader.mjs")).href);
}
args.push("--test", ...testFiles);

const res = spawnSync(process.execPath, args, {
  cwd: root,
  stdio: "inherit",
});
process.exit(res.status ?? 1);
