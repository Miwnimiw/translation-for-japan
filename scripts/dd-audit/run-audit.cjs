"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const OUT_DIR = process.env.KOTOBA_DD_AUDIT_DIR || path.join(os.tmpdir(), "kotoba-dd-audit");
const POST_MODE = process.argv.includes("--post");
const REGEN = process.argv.includes("--regen");

// 1. Ensure compiled electron/dist/image-hash.js is up to date
const tscRes = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "electron:compile"], {
  cwd: REPO_ROOT,
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (tscRes.status !== 0) {
  process.exit(tscRes.status || 1);
}

// 2. Generate corpus into $TEMP/kotoba-dd-audit if needed
const manifestPath = path.join(OUT_DIR, "manifest.json");
if (REGEN || !fs.existsSync(manifestPath)) {
  const psScript = path.join(__dirname, "generate-corpus.ps1");
  const psRes = spawnSync(
    "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psScript, "-OutDir", OUT_DIR],
    { cwd: REPO_ROOT, stdio: "inherit" }
  );
  if (psRes.status !== 0) {
    process.exit(psRes.status || 1);
  }
}

// 3. Run real Electron binary with ELECTRON_RUN_AS_NODE stripped
const electronBin = require("electron");
const env = { ...process.env, KOTOBA_DD_AUDIT_DIR: OUT_DIR };
delete env.ELECTRON_RUN_AS_NODE;

const electronArgs = [path.join(__dirname, "measure-electron.cjs")];
if (POST_MODE) electronArgs.push("--post");

const elRes = spawnSync(electronBin, electronArgs, {
  cwd: REPO_ROOT,
  env,
  stdio: "inherit",
});
process.exit(elRes.status ?? 1);
