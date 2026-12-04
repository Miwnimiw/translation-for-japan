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
exports.WIN_OCR_BOOT_TIMEOUT_MS = exports.WIN_OCR_REQUEST_TIMEOUT_MS = exports.WIN_OCR_IDLE_SHUTDOWN_MS = void 0;
exports.createWindowsOcrWorkerManager = createWindowsOcrWorkerManager;
const childProcess = __importStar(require("child_process"));
const crypto = __importStar(require("crypto"));
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const win_ocr_protocol_1 = require("./win-ocr-protocol");
exports.WIN_OCR_IDLE_SHUTDOWN_MS = 8 * 60 * 1000; // 8 min idle -> shut down persistent worker
exports.WIN_OCR_REQUEST_TIMEOUT_MS = 3000; // 3 s per-request timeout
exports.WIN_OCR_BOOT_TIMEOUT_MS = 8000; // cold PowerShell + WinRT load timeout
function createWindowsOcrWorkerManager(options) {
    const idleShutdownMs = options.idleShutdownMs ?? exports.WIN_OCR_IDLE_SHUTDOWN_MS;
    const requestTimeoutMs = options.requestTimeoutMs ?? exports.WIN_OCR_REQUEST_TIMEOUT_MS;
    const workTempDir = path.join(options.tempDir, "kotoba-win-ocr");
    const isWin32 = process.platform === "win32";
    if (isWin32) {
        try {
            fs.mkdirSync(workTempDir, { recursive: true });
            (0, win_ocr_protocol_1.sweepStaleOcrTempFiles)(workTempDir);
        }
        catch {
            // non-fatal; checked again before writing temp files
        }
    }
    let proc = null;
    let bootPromise = null;
    let idleTimer = null;
    let availableLanguages = null;
    let lastError;
    let nextReqId = 0;
    let activeRequest = null;
    let disposed = false;
    function clearIdleTimer() {
        if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
    }
    function scheduleIdleShutdown() {
        clearIdleTimer();
        if (disposed || !proc)
            return;
        idleTimer = setTimeout(() => {
            idleTimer = null;
            if (activeRequest)
                return;
            shutdownWorker();
        }, idleShutdownMs);
    }
    function failActiveRequest(err) {
        const pending = activeRequest;
        if (!pending)
            return;
        activeRequest = null;
        clearTimeout(pending.timer);
        pending.cleanupAbort?.();
        pending.reject(err);
    }
    function shutdownWorker(reasonError) {
        clearIdleTimer();
        const target = proc;
        proc = null;
        bootPromise = null;
        if (reasonError) {
            failActiveRequest(reasonError);
        }
        if (target) {
            try {
                if (!target.killed && target.stdin.writable) {
                    target.stdin.write((0, win_ocr_protocol_1.encodeLengthPrefixedFrame)({ cmd: "quit" }));
                }
            }
            catch {
                // ignore pipe errors during shutdown
            }
            try {
                target.kill();
            }
            catch {
                // ignore
            }
        }
    }
    function isSupported() {
        return isWin32 && !disposed && fs.existsSync(options.scriptPath);
    }
    function ensureWorkerStarted() {
        if (!isSupported()) {
            return Promise.reject(new Error("Windows OCR worker is not available on this platform"));
        }
        if (proc && !proc.killed && availableLanguages !== null) {
            return Promise.resolve();
        }
        if (bootPromise) {
            return bootPromise;
        }
        bootPromise = new Promise((resolve, reject) => {
            let bootSettled = false;
            const bootTimer = setTimeout(() => {
                if (bootSettled)
                    return;
                bootSettled = true;
                const err = new Error("Windows OCR worker boot timed out");
                lastError = err.message;
                shutdownWorker(err);
                reject(err);
            }, exports.WIN_OCR_BOOT_TIMEOUT_MS);
            let child;
            try {
                child = childProcess.spawn("powershell.exe", [
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    options.scriptPath,
                ], {
                    stdio: ["pipe", "pipe", "pipe"],
                    windowsHide: true,
                    shell: false,
                });
            }
            catch (err) {
                clearTimeout(bootTimer);
                bootSettled = true;
                const spawnErr = err instanceof Error ? err : new Error(String(err));
                lastError = spawnErr.message;
                bootPromise = null;
                reject(spawnErr);
                return;
            }
            proc = child;
            const decoder = (0, win_ocr_protocol_1.createLengthPrefixedFrameDecoder)((raw) => {
                const msg = (raw && typeof raw === "object" ? raw : {});
                if (msg.type === "ready") {
                    const langs = Array.isArray(msg.languages)
                        ? msg.languages.filter((x) => typeof x === "string")
                        : [];
                    availableLanguages = langs;
                    lastError = undefined;
                    if (!bootSettled) {
                        bootSettled = true;
                        clearTimeout(bootTimer);
                        scheduleIdleShutdown();
                        resolve();
                    }
                    return;
                }
                if (activeRequest && typeof msg.id === "number" && msg.id === activeRequest.id) {
                    const pending = activeRequest;
                    activeRequest = null;
                    clearTimeout(pending.timer);
                    pending.cleanupAbort?.();
                    scheduleIdleShutdown();
                    if (msg.ok === true) {
                        const lang = typeof msg.lang === "string" ? msg.lang : "";
                        const rawText = typeof msg.text === "string" ? msg.text : "";
                        pending.resolve({
                            lang,
                            text: (0, win_ocr_protocol_1.postProcessWindowsOcrText)(rawText, lang),
                        });
                    }
                    else {
                        const errCode = typeof msg.error === "string" ? msg.error : "WIN_OCR_ERROR";
                        pending.reject(new Error(errCode));
                    }
                }
            }, (protoErr) => {
                lastError = protoErr.message;
                shutdownWorker(protoErr);
                if (!bootSettled) {
                    bootSettled = true;
                    clearTimeout(bootTimer);
                    reject(protoErr);
                }
            });
            child.stdout.on("data", (chunk) => {
                decoder.push(chunk);
            });
            child.stderr.on("data", () => {
                // Keep stderr drained so pipe never blocks; do not leak sensitive info.
            });
            child.on("error", (err) => {
                lastError = err.message;
                if (proc === child) {
                    proc = null;
                    bootPromise = null;
                }
                failActiveRequest(err);
                if (!bootSettled) {
                    bootSettled = true;
                    clearTimeout(bootTimer);
                    reject(err);
                }
            });
            child.on("exit", (code) => {
                const exitErr = new Error(`Windows OCR worker exited unexpectedly (code ${code ?? "null"})`);
                if (proc === child) {
                    proc = null;
                    bootPromise = null;
                }
                clearIdleTimer();
                failActiveRequest(exitErr);
                if (!bootSettled) {
                    bootSettled = true;
                    clearTimeout(bootTimer);
                    lastError = exitErr.message;
                    reject(exitErr);
                }
            });
        });
        return bootPromise;
    }
    async function getLanguageStatus(probeIfUnchecked = true) {
        if (!isSupported()) {
            return (0, win_ocr_protocol_1.buildWindowsOcrLanguageStatus)([], false, true, "Windows OCR is available on Windows only");
        }
        if (availableLanguages === null && probeIfUnchecked) {
            try {
                await ensureWorkerStarted();
            }
            catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                return (0, win_ocr_protocol_1.buildWindowsOcrLanguageStatus)([], true, true, msg);
            }
        }
        return (0, win_ocr_protocol_1.buildWindowsOcrLanguageStatus)(availableLanguages ?? [], true, availableLanguages !== null, lastError);
    }
    async function recognize(imageBuffer, ext, langTag, signal) {
        if (signal?.aborted) {
            const err = new Error("Aborted");
            err.name = "AbortError";
            throw err;
        }
        clearIdleTimer();
        await ensureWorkerStarted();
        if (signal?.aborted) {
            const err = new Error("Aborted");
            err.name = "AbortError";
            throw err;
        }
        if (!proc || proc.killed || !proc.stdin.writable) {
            throw new Error("Windows OCR worker pipe is unavailable");
        }
        // Cancel any leftover active request (single-request worker serialized cleanly).
        if (activeRequest) {
            const superseded = new Error("Aborted");
            superseded.name = "AbortError";
            failActiveRequest(superseded);
        }
        fs.mkdirSync(workTempDir, { recursive: true });
        const tempFile = path.join(workTempDir, `${win_ocr_protocol_1.OCR_TEMP_FILE_PREFIX}${crypto.randomUUID()}.${ext}`);
        fs.writeFileSync(tempFile, imageBuffer);
        try {
            const id = ++nextReqId;
            return await new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    const timeoutErr = new Error("WIN_OCR_TIMEOUT");
                    shutdownWorker(timeoutErr);
                }, requestTimeoutMs);
                let cleanupAbort;
                if (signal) {
                    const onAbort = () => {
                        const abortErr = new Error("Aborted");
                        abortErr.name = "AbortError";
                        if (activeRequest && activeRequest.id === id) {
                            failActiveRequest(abortErr);
                        }
                    };
                    signal.addEventListener("abort", onAbort, { once: true });
                    cleanupAbort = () => signal.removeEventListener("abort", onAbort);
                }
                activeRequest = { id, resolve, reject, timer, cleanupAbort };
                try {
                    proc.stdin.write((0, win_ocr_protocol_1.encodeLengthPrefixedFrame)({
                        cmd: "ocr",
                        id,
                        filePath: tempFile,
                        lang: langTag,
                    }));
                }
                catch (writeErr) {
                    const err = writeErr instanceof Error ? writeErr : new Error(String(writeErr));
                    shutdownWorker(err);
                }
            });
        }
        finally {
            try {
                fs.rmSync(tempFile, { force: true });
            }
            catch {
                // ignore transient delete errors; swept on next startup
            }
            scheduleIdleShutdown();
        }
    }
    function dispose() {
        disposed = true;
        const err = new Error("Windows OCR worker disposed");
        err.name = "AbortError";
        shutdownWorker(err);
        (0, win_ocr_protocol_1.sweepStaleOcrTempFiles)(workTempDir);
    }
    return {
        isSupported,
        getCachedLanguages: () => (availableLanguages ? [...availableLanguages] : null),
        getLanguageStatus,
        recognize,
        dispose,
    };
}
//# sourceMappingURL=win-ocr.js.map