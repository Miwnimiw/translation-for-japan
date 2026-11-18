"use strict";

const { spawn } = require("node:child_process");
const electronExecutable = require("electron");

if (typeof electronExecutable !== "string" || !electronExecutable) {
  console.error(
    "[Kotoba Launcher] Failed to resolve Electron executable path from 'electron' package."
  );
  process.exit(1);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronExecutable, [".", ...process.argv.slice(2)], {
  cwd: process.cwd(),
  env,
  stdio: "inherit",
  windowsHide: false,
});

let childExited = false;

child.on("error", (err) => {
  childExited = true;
  console.error(
    "[Kotoba Launcher] Failed to start Electron process:",
    err instanceof Error ? err.message : String(err)
  );
  process.exit(1);
});

child.on("close", (code, signal) => {
  childExited = true;
  if (code === null) {
    console.error(`[Kotoba Launcher] Electron exited with signal ${signal}`);
    process.exit(1);
  }
  process.exit(code);
});

function forwardSignal(signal) {
  process.on(signal, () => {
    if (!childExited && !child.killed) {
      try {
        child.kill(signal);
      } catch {
        // Ignore if already terminated
      }
    }
  });
}

forwardSignal("SIGINT");
forwardSignal("SIGTERM");
forwardSignal("SIGBREAK");

process.on("exit", () => {
  if (!childExited && !child.killed) {
    try {
      child.kill();
    } catch {
      // Ignore if already terminated
    }
  }
});
