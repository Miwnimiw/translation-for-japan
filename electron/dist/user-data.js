"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProfileConflictError = void 0;
exports.isSafeTemporarySmokeProfilePath = isSafeTemporarySmokeProfilePath;
exports.isWritableDirectory = isWritableDirectory;
exports.resolveUserDataConfig = resolveUserDataConfig;
exports.hasExistingProfileData = hasExistingProfileData;
exports.hasVerifiedLegacyProductionMetadata = hasVerifiedLegacyProductionMetadata;
exports.runSafeMigration = runSafeMigration;
exports.writeProfileMetadata = writeProfileMetadata;
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
class ProfileConflictError extends Error {
    constructor(message) {
        super(message);
        this.name = "ProfileConflictError";
    }
}
exports.ProfileConflictError = ProfileConflictError;
function normalizeComparisonPath(p) {
    const resolved = path.resolve(p).replace(/[\\/]+$/, "");
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}
function isSameOrSubPath(candidate, base) {
    const normCandidate = normalizeComparisonPath(candidate);
    const normBase = normalizeComparisonPath(base);
    const sep = process.platform === "win32" ? "\\" : path.sep;
    return normCandidate === normBase || normCandidate.startsWith(normBase + sep);
}
const SMOKE_PROFILE_BASENAME_RE = /^kotoba-smoke-[a-z0-9_-]+$/i;
const RESERVED_PROFILE_BASENAMES = new Set([
    "kotoba",
    "kotoba-dev",
    "kotoba-preview",
    "kotoba-data",
    "kotoba-japanese-english-translator",
]);
function resolveCanonicalPath(p) {
    const resolved = path.resolve(p);
    try {
        return fs.realpathSync(resolved);
    }
    catch {
        return resolved;
    }
}
/**
 * Validates that a candidate directory is strictly a direct, non-symlink temporary
 * smoke-profile directory under `tempDir` and never overlaps any real Kotoba userData profile.
 */
function isSafeTemporarySmokeProfilePath(candidateDir, tempDir, reservedDirs) {
    if (!candidateDir || !candidateDir.trim() || !tempDir || !tempDir.trim()) {
        return false;
    }
    const resolvedCandidate = path.resolve(candidateDir.trim());
    try {
        if (fs.existsSync(resolvedCandidate) && fs.lstatSync(resolvedCandidate).isSymbolicLink()) {
            return false;
        }
    }
    catch {
        return false;
    }
    const canonicalCandidate = resolveCanonicalPath(resolvedCandidate);
    const canonicalTemp = resolveCanonicalPath(tempDir.trim());
    const normCandidate = normalizeComparisonPath(canonicalCandidate);
    const normTemp = normalizeComparisonPath(canonicalTemp);
    const normParent = normalizeComparisonPath(path.dirname(canonicalCandidate));
    if (normCandidate === normTemp || normParent !== normTemp) {
        return false;
    }
    const baseName = path.basename(canonicalCandidate);
    if (!SMOKE_PROFILE_BASENAME_RE.test(baseName)) {
        return false;
    }
    if (RESERVED_PROFILE_BASENAMES.has(baseName.toLowerCase())) {
        return false;
    }
    const reservedList = [
        reservedDirs.production,
        reservedDirs.development,
        reservedDirs.preview,
        reservedDirs.legacyAmbiguous,
    ];
    for (const reserved of reservedList) {
        if (isSameOrSubPath(canonicalCandidate, reserved) ||
            isSameOrSubPath(reserved, canonicalCandidate)) {
            return false;
        }
    }
    return true;
}
function isWritableDirectory(dir) {
    try {
        fs.mkdirSync(dir, { recursive: true });
        const probe = path.join(dir, `.write-test-${process.pid}-${Date.now()}`);
        fs.writeFileSync(probe, "ok", "utf-8");
        fs.rmSync(probe, { force: true });
        return true;
    }
    catch {
        return false;
    }
}
/**
 * Resolves the isolated userData directory for the current runtime mode.
 *
 * Mapping:
 *  - Development (`!isPackaged && NODE_ENV === "development"`): `%APPDATA%\Kotoba-Dev`
 *  - Preview     (`!isPackaged && NODE_ENV !== "development"`): `%APPDATA%\Kotoba-Preview`
 *  - Packaged NSIS Installer (`isPackaged && !isPortable`):     `%APPDATA%\Kotoba`
 *  - Packaged Portable       (`isPackaged && isPortable`):      `<PORTABLE_EXECUTABLE_DIR>\Kotoba-Data`
 *  - Smoke Test (when no explicit override is provided):        isolated temp dir in `os.tmpdir()`
 */
function resolveUserDataConfig(input) {
    const appDataDir = path.resolve(input.appDataDir);
    const tempDir = path.resolve(input.tempDir || os.tmpdir());
    const portableDirRaw = input.portableExecutableDir?.trim() ||
        (input.portableExecutableFile?.trim()
            ? path.dirname(input.portableExecutableFile.trim())
            : "");
    const isPortable = Boolean(portableDirRaw);
    const isDev = !input.isPackaged && input.nodeEnv === "development";
    const isPreview = !input.isPackaged && !isDev && !isPortable;
    const isSmokeTest = Boolean(input.isSmokeTest);
    const mode = isPortable
        ? "portable"
        : input.isPackaged
            ? "production"
            : isDev
                ? "development"
                : "preview";
    const reservedDirs = {
        production: path.join(appDataDir, "Kotoba"),
        development: path.join(appDataDir, "Kotoba-Dev"),
        preview: path.join(appDataDir, "Kotoba-Preview"),
        legacyAmbiguous: path.join(appDataDir, "kotoba-japanese-english-translator"),
    };
    // 1. Explicit KOTOBA_USER_DATA_DIR override (highest priority, with production safety check)
    if (input.explicitUserDataDir && input.explicitUserDataDir.trim()) {
        const resolvedOverride = path.resolve(input.explicitUserDataDir.trim());
        if (input.isPackaged || mode === "production" || mode === "portable") {
            if (isSameOrSubPath(resolvedOverride, reservedDirs.development) ||
                isSameOrSubPath(resolvedOverride, reservedDirs.preview)) {
                throw new ProfileConflictError(`Refusing to use reserved Development/Preview profile (${resolvedOverride}) in packaged ${mode} mode.`);
            }
        }
        return {
            mode,
            userDataDir: resolvedOverride,
            isPortable,
            isDev,
            isPreview,
            isSmokeTest,
            isTemporarySmokeProfile: false,
            managedExternallyByLauncher: false,
            usedExplicitOverride: true,
            reservedDirs,
        };
    }
    // 2. Smoke-test isolation (never touch real user or developer profiles)
    if (isSmokeTest) {
        if (input.smokeProfileDir && input.smokeProfileDir.trim()) {
            const providedSmokeDir = path.resolve(input.smokeProfileDir.trim());
            if (!isSafeTemporarySmokeProfilePath(providedSmokeDir, tempDir, reservedDirs)) {
                throw new ProfileConflictError(`Refusing unsafe smoke profile directory (${providedSmokeDir}); must be a direct kotoba-smoke-* child of temporary directory (${tempDir}).`);
            }
            return {
                mode,
                userDataDir: providedSmokeDir,
                isPortable,
                isDev,
                isPreview,
                isSmokeTest: true,
                isTemporarySmokeProfile: true,
                managedExternallyByLauncher: true,
                usedExplicitOverride: false,
                reservedDirs,
            };
        }
        const smokeDir = fs.mkdtempSync(path.join(tempDir, `kotoba-smoke-${mode}-`));
        return {
            mode,
            userDataDir: smokeDir,
            isPortable,
            isDev,
            isPreview,
            isSmokeTest: true,
            isTemporarySmokeProfile: true,
            managedExternallyByLauncher: false,
            usedExplicitOverride: false,
            reservedDirs,
        };
    }
    // 3. Portable mode: Kotoba-Data beside the actual portable executable
    if (mode === "portable") {
        const portableExecDir = path.resolve(portableDirRaw);
        if (isSameOrSubPath(portableExecDir, tempDir)) {
            throw new ProfileConflictError(`Portable executable directory (${portableExecDir}) resolved inside temporary directory (${tempDir}). Refusing to store persistent data in temp.`);
        }
        const portableDataDir = path.join(portableExecDir, "Kotoba-Data");
        if (isSameOrSubPath(portableDataDir, reservedDirs.development) ||
            isSameOrSubPath(portableDataDir, reservedDirs.preview)) {
            throw new ProfileConflictError(`Portable data directory (${portableDataDir}) conflicts with reserved Development/Preview profile.`);
        }
        return {
            mode,
            userDataDir: portableDataDir,
            isPortable: true,
            isDev: false,
            isPreview: false,
            isSmokeTest: false,
            isTemporarySmokeProfile: false,
            managedExternallyByLauncher: false,
            usedExplicitOverride: false,
            reservedDirs,
        };
    }
    // 4. Standard profile mapping per mode
    const targetDir = mode === "production"
        ? reservedDirs.production
        : mode === "development"
            ? reservedDirs.development
            : reservedDirs.preview;
    return {
        mode,
        userDataDir: targetDir,
        isPortable: false,
        isDev,
        isPreview,
        isSmokeTest: false,
        isTemporarySmokeProfile: false,
        managedExternallyByLauncher: false,
        usedExplicitOverride: false,
        reservedDirs,
    };
}
/**
 * Checks whether a profile directory already contains user data or profile state.
 */
function hasExistingProfileData(dir) {
    if (!fs.existsSync(dir))
        return false;
    const markers = [
        path.join(dir, "Local Storage", "leveldb"),
        path.join(dir, "IndexedDB"),
        path.join(dir, "settings.json"),
        path.join(dir, "gemini-key.bin"),
        path.join(dir, "cloud-ai-keys.bin"),
        path.join(dir, "migration.json"),
        path.join(dir, "profile-meta.json"),
    ];
    return markers.some((m) => fs.existsSync(m));
}
/**
 * Checks whether a legacy directory contains explicit, verifiable production metadata.
 * Pre-isolation `%APPDATA%\kotoba-japanese-english-translator` was shared by `electron:dev`
 * and lacks `profile-meta.json` with `mode: "production"`, so it is treated as ambiguous
 * and is never automatically copied into a clean Production profile.
 */
function hasVerifiedLegacyProductionMetadata(sourceDir) {
    const metaPath = path.join(sourceDir, "profile-meta.json");
    if (!fs.existsSync(metaPath))
        return false;
    try {
        const raw = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
        return (raw &&
            typeof raw === "object" &&
            raw.appId === "com.kotoba.translator" &&
            raw.mode === "production" &&
            raw.legacyProductionVerified === true);
    }
    catch {
        return false;
    }
}
function verifyCopiedDirectory(srcDir, dstDir) {
    if (!fs.existsSync(srcDir))
        return { ok: true, count: 0 };
    if (!fs.existsSync(dstDir))
        return { ok: false, count: 0 };
    let count = 0;
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
        const srcPath = path.join(srcDir, entry.name);
        const dstPath = path.join(dstDir, entry.name);
        if (entry.isDirectory()) {
            const sub = verifyCopiedDirectory(srcPath, dstPath);
            if (!sub.ok)
                return { ok: false, count };
            count += sub.count;
        }
        else if (entry.isFile()) {
            if (!fs.existsSync(dstPath))
                return { ok: false, count };
            if (fs.statSync(srcPath).size !== fs.statSync(dstPath).size) {
                return { ok: false, count };
            }
            count++;
        }
    }
    return { ok: true, count };
}
/**
 * Safe, idempotent, copy-and-verify migration for Production profile only.
 *
 * Rules enforced:
 *  1. Never runs for Development, Preview, Portable, or Smoke-Test profiles.
 *  2. Never overwrites a non-empty Production profile (`existing-profile-preserved`).
 *  3. Never copies from `Kotoba-Dev` or `Kotoba-Preview`.
 *  4. Never migrates based solely on a legacy directory being non-empty; requires
 *     verified production metadata (`hasVerifiedLegacyProductionMetadata`).
 *  5. If the historical `%APPDATA%\kotoba-japanese-english-translator` directory exists
 *     without verified production metadata, stops migration and reports
 *     `stopped-ambiguous-source` while leaving the source untouched.
 *  6. Performs copy-and-verify before writing `migration.json` and never deletes source files.
 */
function runSafeMigration(config) {
    const target = config.userDataDir;
    if (config.isSmokeTest || config.mode !== "production") {
        return {
            status: "not-applicable",
            targetDir: target,
            reason: `Migration only applies to standard production profile (current mode: ${config.mode}).`,
        };
    }
    // Never overwrite an existing Production profile.
    if (hasExistingProfileData(target)) {
        return {
            status: "existing-profile-preserved",
            targetDir: target,
            reason: "Existing production profile detected; preserved without modification.",
        };
    }
    const legacyDir = config.reservedDirs.legacyAmbiguous;
    const legacyLevelDb = path.join(legacyDir, "Local Storage", "leveldb");
    if (!fs.existsSync(legacyDir) || !fs.existsSync(legacyLevelDb)) {
        return {
            status: "no-legacy-source",
            targetDir: target,
        };
    }
    // Stop if legacy directory lacks explicit production verification metadata.
    if (!hasVerifiedLegacyProductionMetadata(legacyDir)) {
        return {
            status: "stopped-ambiguous-source",
            targetDir: target,
            sourceDir: legacyDir,
            reason: "Historical directory 'kotoba-japanese-english-translator' lacks verified production metadata and may contain pre-v1.0.1 development data. Migration stopped safely; source left intact.",
        };
    }
    try {
        fs.mkdirSync(target, { recursive: true });
        const srcLS = path.join(legacyDir, "Local Storage");
        const dstLS = path.join(target, "Local Storage");
        fs.cpSync(srcLS, dstLS, { recursive: true });
        const srcIDB = path.join(legacyDir, "IndexedDB");
        const dstIDB = path.join(target, "IndexedDB");
        if (fs.existsSync(srcIDB)) {
            fs.cpSync(srcIDB, dstIDB, { recursive: true });
        }
        for (const file of ["settings.json", "gemini-key.bin", "cloud-ai-keys.bin"]) {
            const srcFile = path.join(legacyDir, file);
            const dstFile = path.join(target, file);
            if (fs.existsSync(srcFile) && !fs.existsSync(dstFile)) {
                fs.copyFileSync(srcFile, dstFile);
            }
        }
        const checkLS = verifyCopiedDirectory(srcLS, dstLS);
        const checkIDB = fs.existsSync(srcIDB)
            ? verifyCopiedDirectory(srcIDB, dstIDB)
            : { ok: true, count: 0 };
        if (!checkLS.ok || !checkIDB.ok || checkLS.count === 0) {
            return {
                status: "failed-verification",
                targetDir: target,
                sourceDir: legacyDir,
                reason: "Copy verification failed; migration not marked complete.",
            };
        }
        const totalVerified = checkLS.count + checkIDB.count;
        fs.writeFileSync(path.join(target, "migration.json"), JSON.stringify({
            status: "migrated",
            copiedFrom: legacyDir,
            verifiedFiles: totalVerified,
            at: new Date().toISOString(),
        }, null, 2), "utf-8");
        return {
            status: "migrated",
            targetDir: target,
            sourceDir: legacyDir,
            verifiedFiles: totalVerified,
        };
    }
    catch (err) {
        return {
            status: "failed-verification",
            targetDir: target,
            sourceDir: legacyDir,
            reason: err instanceof Error ? err.message : String(err),
        };
    }
}
function writeProfileMetadata(userDataDir, mode, version) {
    try {
        fs.mkdirSync(userDataDir, { recursive: true });
        const metaPath = path.join(userDataDir, "profile-meta.json");
        let createdAt = new Date().toISOString();
        if (fs.existsSync(metaPath)) {
            try {
                const existing = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
                if (typeof existing?.createdAt === "string")
                    createdAt = existing.createdAt;
            }
            catch {
                // ignore malformed metadata
            }
        }
        fs.writeFileSync(metaPath, JSON.stringify({
            appId: "com.kotoba.translator",
            mode,
            version,
            createdAt,
            updatedAt: new Date().toISOString(),
        }, null, 2), "utf-8");
    }
    catch {
        // non-fatal
    }
}
//# sourceMappingURL=user-data.js.map