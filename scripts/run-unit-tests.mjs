// Cross-platform unit test runner for Node 20 / 22 / 26+ (Windows, macOS, Linux).
// Expands `tests/*.test.mjs` explicitly in JS instead of relying on shell glob expansion
// or `node --test tests/` directory discovery (which fails on Node 22).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const testsDir = path.resolve(process.cwd(), "tests");
if (!fs.existsSync(testsDir)) {
  console.error(`[run-unit-tests] tests directory not found: ${testsDir}`);
  process.exit(1);
}

const testFiles = fs
  .readdirSync(testsDir)
  .filter((name) => name.endsWith(".test.mjs"))
  .sort()
  .map((name) => path.join("tests", name));

if (testFiles.length === 0) {
  console.error("[run-unit-tests] no *.test.mjs files found in tests/");
  process.exit(1);
}

const extraArgs = process.argv.slice(2);
const result = spawnSync(process.execPath, ["--test", ...extraArgs, ...testFiles], {
  stdio: "inherit",
});

if (result.error) {
  console.error(`[run-unit-tests] failed to launch node --test: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
