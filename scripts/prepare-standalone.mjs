// Prepares .next/standalone for packaging inside Electron.
//  - copies .next/static and public/ next to server.js (Next.js does not do this itself)
//  - removes any .env* files so no secrets are ever packaged
// Run after `next build`.
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const standalone = path.join(root, ".next", "standalone");
const serverJs = path.join(standalone, "server.js");

if (!fs.existsSync(serverJs)) {
  console.error(
    "[prepare-standalone] .next/standalone/server.js not found. " +
    'Run "next build" with output: "standalone" first.'
  );
  process.exit(1);
}

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return false;
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true });
  return true;
}

copyDir(path.join(root, ".next", "static"), path.join(standalone, ".next", "static"));
console.log("[prepare-standalone] copied .next/static");

if (copyDir(path.join(root, "public"), path.join(standalone, "public"))) {
  console.log("[prepare-standalone] copied public/");
}

if (copyDir(path.join(root, "gif-refs"), path.join(standalone, "gif-refs"))) {
  console.log("[prepare-standalone] copied gif-refs/");
}

// Never ship secrets or user profile artifacts: strip every .env* file and any
// profile/credential files from the standalone tree.
const FORBIDDEN_FILES = new Set([
  "gemini-key.bin",
  "settings.json",
  "migration.json",
  "profile-meta.json",
  "smoke-test.json",
]);
const FORBIDDEN_DIRS = new Set([
  "Kotoba-Data",
  "Kotoba-Dev",
  "Kotoba-Preview",
  "Local Storage",
  "IndexedDB",
]);

let removed = 0;
function stripForbidden(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (FORBIDDEN_DIRS.has(entry.name)) {
        fs.rmSync(full, { recursive: true, force: true });
        removed++;
      } else if (entry.name !== "node_modules") {
        stripForbidden(full);
      }
    } else if (entry.name.startsWith(".env") || FORBIDDEN_FILES.has(entry.name)) {
      fs.rmSync(full, { force: true });
      removed++;
    }
  }
}
stripForbidden(standalone);
console.log(`[prepare-standalone] removed ${removed} forbidden/env item(s) from standalone output`);
console.log("[prepare-standalone] done");
