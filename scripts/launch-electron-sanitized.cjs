"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const SMOKE_OWNER_MARKER_FILE = ".kotoba-smoke-owner.json";
const SMOKE_OWNER_SCHEMA = "kotoba-smoke-owner-v1";
const SMOKE_DIR_PREFIX = "kotoba-smoke-launcher-";
const SMOKE_BASENAME_RE = /^kotoba-smoke-[a-z0-9_-]+$/i;
const RESERVED_PROFILE_BASENAMES = new Set([
  "kotoba",
  "kotoba-dev",
  "kotoba-preview",
  "kotoba-data",
  "kotoba-japanese-english-translator",
]);
const RETRYABLE_CLEANUP_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY", "EMFILE"]);
const DEFAULT_RETRY_DELAYS_MS = [150, 250, 350, 500, 500, 500, 500];

function normalizeForComparison(p) {
  const resolved = path.resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSameOrSubPath(candidate, base) {
  const normCandidate = normalizeForComparison(candidate);
  const normBase = normalizeForComparison(base);
  const sep = process.platform === "win32" ? "\\" : path.sep;
  return normCandidate === normBase || normCandidate.startsWith(normBase + sep);
}

function isSmokeTestInvocation(argv = process.argv.slice(2), env = process.env) {
  return argv.includes("--smoke-test") || env.KOTOBA_SMOKE_TEST === "1";
}

function shouldLauncherManageSmokeProfile(argv = process.argv.slice(2), env = process.env) {
  if (!isSmokeTestInvocation(argv, env)) return false;
  if (typeof env.KOTOBA_USER_DATA_DIR === "string" && env.KOTOBA_USER_DATA_DIR.trim()) {
    return false;
  }
  if (typeof env.KOTOBA_SMOKE_PROFILE_DIR === "string" && env.KOTOBA_SMOKE_PROFILE_DIR.trim()) {
    return false;
  }
  return true;
}

function getReservedProfileDirs(appDataDir) {
  if (!appDataDir || typeof appDataDir !== "string" || !appDataDir.trim()) {
    return [];
  }
  const base = path.resolve(appDataDir.trim());
  return [
    path.join(base, "Kotoba"),
    path.join(base, "Kotoba-Dev"),
    path.join(base, "Kotoba-Preview"),
    path.join(base, "kotoba-japanese-english-translator"),
  ];
}

function createOwnedSmokeProfileDir(options = {}) {
  const rawTemp = options.tempDir || os.tmpdir();
  const tempRoot = fs.realpathSync(path.resolve(rawTemp));
  const launcherPid = Number.isInteger(options.launcherPid) ? options.launcherPid : process.pid;
  const ownerNonce =
    typeof options.ownerNonce === "string" && options.ownerNonce.length >= 8
      ? options.ownerNonce
      : crypto.randomBytes(16).toString("hex");

  const dirPath = fs.mkdtempSync(path.join(tempRoot, SMOKE_DIR_PREFIX));
  const markerPath = path.join(dirPath, SMOKE_OWNER_MARKER_FILE);
  const markerPayload = {
    schema: SMOKE_OWNER_SCHEMA,
    launcherPid,
    ownerNonce,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(markerPath, JSON.stringify(markerPayload, null, 2), "utf8");

  return {
    dirPath,
    tempRoot,
    launcherPid,
    ownerNonce,
    markerPath,
  };
}

function validateOwnedSmokeProfileDir(owned, options = {}) {
  if (
    !owned ||
    typeof owned.dirPath !== "string" ||
    !owned.dirPath.trim() ||
    typeof owned.tempRoot !== "string" ||
    !owned.tempRoot.trim() ||
    typeof owned.ownerNonce !== "string" ||
    !owned.ownerNonce.trim() ||
    !Number.isInteger(owned.launcherPid)
  ) {
    return { ok: false, reason: "invalid_ownership_record" };
  }

  const targetDir = path.resolve(owned.dirPath.trim());
  const appDataDir = options.appDataDir !== undefined ? options.appDataDir : process.env.APPDATA;
  const reservedDirs = [
    ...getReservedProfileDirs(appDataDir),
    ...(Array.isArray(options.reservedDirs) ? options.reservedDirs : []),
  ];

  // Reject reserved Kotoba userData paths even before checking disk existence.
  for (const reserved of reservedDirs) {
    if (isSameOrSubPath(targetDir, reserved) || isSameOrSubPath(reserved, targetDir)) {
      return { ok: false, reason: "matches_reserved_user_data_dir" };
    }
  }
  if (
    typeof appDataDir === "string" &&
    appDataDir.trim() &&
    isSameOrSubPath(targetDir, path.resolve(appDataDir.trim()))
  ) {
    return { ok: false, reason: "inside_appdata_dir" };
  }

  let lstat;
  try {
    lstat = fs.lstatSync(targetDir);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return { ok: true, alreadyRemoved: true, realTarget: targetDir };
    }
    return { ok: false, reason: `lstat_failed:${err && err.code ? err.code : "UNKNOWN"}` };
  }

  if (lstat.isSymbolicLink()) {
    return { ok: false, reason: "target_is_symlink" };
  }
  if (!lstat.isDirectory()) {
    return { ok: false, reason: "target_not_directory" };
  }

  let realTarget;
  let realTempRoot;
  try {
    realTarget = fs.realpathSync(targetDir);
    realTempRoot = fs.realpathSync(path.resolve(owned.tempRoot.trim()));
  } catch (err) {
    return { ok: false, reason: `realpath_failed:${err && err.code ? err.code : "UNKNOWN"}` };
  }

  const normTarget = normalizeForComparison(realTarget);
  const normParent = normalizeForComparison(path.dirname(realTarget));
  const normTemp = normalizeForComparison(realTempRoot);

  if (normTarget === normTemp || normParent !== normTemp) {
    return { ok: false, reason: "not_direct_child_of_temp_root" };
  }

  const baseName = path.basename(realTarget);
  if (!SMOKE_BASENAME_RE.test(baseName) || RESERVED_PROFILE_BASENAMES.has(baseName.toLowerCase())) {
    return { ok: false, reason: "invalid_smoke_basename" };
  }

  for (const reserved of reservedDirs) {
    if (isSameOrSubPath(realTarget, reserved) || isSameOrSubPath(reserved, realTarget)) {
      return { ok: false, reason: "canonical_matches_reserved_user_data_dir" };
    }
  }

  const markerPath = path.join(realTarget, SMOKE_OWNER_MARKER_FILE);
  let markerStat;
  try {
    markerStat = fs.lstatSync(markerPath);
  } catch {
    return { ok: false, reason: "missing_owner_marker" };
  }
  if (markerStat.isSymbolicLink() || !markerStat.isFile()) {
    return { ok: false, reason: "invalid_owner_marker_file" };
  }

  let parsedMarker;
  try {
    parsedMarker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
  } catch {
    return { ok: false, reason: "corrupt_owner_marker" };
  }

  if (
    !parsedMarker ||
    parsedMarker.schema !== SMOKE_OWNER_SCHEMA ||
    parsedMarker.launcherPid !== owned.launcherPid ||
    parsedMarker.ownerNonce !== owned.ownerNonce
  ) {
    return { ok: false, reason: "owner_marker_mismatch" };
  }

  return { ok: true, alreadyRemoved: false, realTarget };
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function removeDirectoryPreservingMarkerUntilLast(realTarget) {
  const entries = await fs.promises.readdir(realTarget);
  for (const name of entries) {
    if (name === SMOKE_OWNER_MARKER_FILE) continue;
    await fs.promises.rm(path.join(realTarget, name), { recursive: true, force: false });
  }
  await fs.promises.rm(realTarget, { recursive: true, force: false });
}

async function removeOwnedSmokeProfileDir(owned, options = {}) {
  const validation = validateOwnedSmokeProfileDir(owned, options);
  if (!validation.ok) {
    return {
      status: "rejected",
      reason: validation.reason,
      attempts: 0,
      dirPath: owned && typeof owned.dirPath === "string" ? owned.dirPath : null,
    };
  }
  if (validation.alreadyRemoved) {
    return {
      status: "already_removed",
      attempts: 0,
      dirPath: validation.realTarget,
    };
  }

  const rmFn =
    typeof options.rmFn === "function"
      ? options.rmFn
      : (target) => removeDirectoryPreservingMarkerUntilLast(target);
  const sleepFn = typeof options.sleepFn === "function" ? options.sleepFn : defaultSleep;
  const onAttemptError = typeof options.onAttemptError === "function" ? options.onAttemptError : null;
  const retryDelays = Array.isArray(options.retryDelaysMs)
    ? options.retryDelaysMs
    : DEFAULT_RETRY_DELAYS_MS;
  const maxAttempts =
    Number.isInteger(options.maxAttempts) && options.maxAttempts >= 1
      ? options.maxAttempts
      : retryDelays.length + 1;

  let lastErr = null;
  let attemptsMade = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attemptsMade = attempt;
    try {
      await rmFn(validation.realTarget, { recursive: true, force: false });
      return {
        status: "removed",
        attempts: attempt,
        dirPath: validation.realTarget,
      };
    } catch (err) {
      if (err && err.code === "ENOENT") {
        return {
          status: "already_removed",
          attempts: attempt,
          dirPath: validation.realTarget,
        };
      }
      lastErr = err;
      const code = err && typeof err.code === "string" ? err.code : "UNKNOWN";
      if (onAttemptError) onAttemptError(err, attempt);
      if (RETRYABLE_CLEANUP_CODES.has(code) && attempt < maxAttempts) {
        const delayMs = retryDelays[Math.min(attempt - 1, retryDelays.length - 1)] ?? 250;
        await sleepFn(delayMs);
        continue;
      }
      break;
    }
  }

  return {
    status: "failed",
    code: lastErr && typeof lastErr.code === "string" ? lastErr.code : "UNKNOWN",
    message: lastErr instanceof Error ? lastErr.message : String(lastErr),
    attempts: attemptsMade,
    dirPath: validation.realTarget,
  };
}

function runCli() {
  const electronExecutable = require("electron");

  if (typeof electronExecutable !== "string" || !electronExecutable) {
    console.error(
      "[Kotoba Launcher] Failed to resolve Electron executable path from 'electron' package."
    );
    process.exit(1);
  }

  const userArgs = process.argv.slice(2);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  let ownedSmoke = null;
  if (shouldLauncherManageSmokeProfile(userArgs, env)) {
    try {
      ownedSmoke = createOwnedSmokeProfileDir();
      env.KOTOBA_SMOKE_PROFILE_DIR = ownedSmoke.dirPath;
    } catch (err) {
      console.error(
        "[Kotoba Launcher] Failed to create temporary smoke profile directory:",
        err instanceof Error ? err.message : String(err)
      );
      process.exit(1);
    }
  }

  const child = spawn(electronExecutable, [".", ...userArgs], {
    cwd: process.cwd(),
    env,
    stdio: "inherit",
    windowsHide: false,
  });

  let childExited = false;
  let cleanupPromise = null;

  function runCleanupOnce() {
    if (!ownedSmoke) return Promise.resolve(null);
    if (!cleanupPromise) {
      cleanupPromise = removeOwnedSmokeProfileDir(ownedSmoke).then((result) => {
        if (result.status === "failed" || result.status === "rejected") {
          console.error(
            `[Kotoba Launcher] Smoke profile cleanup ${result.status} (${result.code || result.reason}) for ${result.dirPath} after ${result.attempts} attempt(s): ${result.message || result.reason}`
          );
        }
        return result;
      });
    }
    return cleanupPromise;
  }

  child.on("error", async (err) => {
    childExited = true;
    console.error(
      "[Kotoba Launcher] Failed to start Electron process:",
      err instanceof Error ? err.message : String(err)
    );
    await runCleanupOnce();
    process.exit(1);
  });

  child.on("close", async (code, signal) => {
    childExited = true;
    await runCleanupOnce();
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
}

if (require.main === module) {
  runCli();
}

module.exports = {
  SMOKE_OWNER_MARKER_FILE,
  SMOKE_OWNER_SCHEMA,
  RETRYABLE_CLEANUP_CODES,
  isSmokeTestInvocation,
  shouldLauncherManageSmokeProfile,
  createOwnedSmokeProfileDir,
  validateOwnedSmokeProfileDir,
  removeOwnedSmokeProfileDir,
};
