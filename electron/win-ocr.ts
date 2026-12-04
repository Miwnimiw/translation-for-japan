import * as childProcess from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  WindowsOcrLanguageStatus,
  OCR_TEMP_FILE_PREFIX,
  buildWindowsOcrLanguageStatus,
  createLengthPrefixedFrameDecoder,
  encodeLengthPrefixedFrame,
  postProcessWindowsOcrText,
  sweepStaleOcrTempFiles,
} from "./win-ocr-protocol";

export const WIN_OCR_IDLE_SHUTDOWN_MS = 8 * 60 * 1000; // 8 min idle -> shut down persistent worker
export const WIN_OCR_REQUEST_TIMEOUT_MS = 3_000; // 3 s per-request timeout
export const WIN_OCR_BOOT_TIMEOUT_MS = 8_000; // cold PowerShell + WinRT load timeout

export interface WindowsOcrRecognizeResult {
  text: string;
  lang: string;
}

export interface WindowsOcrWorkerManager {
  isSupported: () => boolean;
  getCachedLanguages: () => string[] | null;
  getLanguageStatus: (probeIfUnchecked?: boolean) => Promise<WindowsOcrLanguageStatus>;
  recognize: (
    imageBuffer: Buffer,
    ext: "png" | "jpg",
    langTag: string,
    signal?: AbortSignal
  ) => Promise<WindowsOcrRecognizeResult>;
  dispose: () => void;
}

interface PendingRequest {
  id: number;
  resolve: (value: WindowsOcrRecognizeResult) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
}

interface WorkerMessage {
  type?: unknown;
  id?: unknown;
  ok?: unknown;
  languages?: unknown;
  lang?: unknown;
  text?: unknown;
  error?: unknown;
}

export function createWindowsOcrWorkerManager(options: {
  scriptPath: string;
  tempDir: string;
  idleShutdownMs?: number;
  requestTimeoutMs?: number;
}): WindowsOcrWorkerManager {
  const idleShutdownMs = options.idleShutdownMs ?? WIN_OCR_IDLE_SHUTDOWN_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? WIN_OCR_REQUEST_TIMEOUT_MS;
  const workTempDir = path.join(options.tempDir, "kotoba-win-ocr");
  const isWin32 = process.platform === "win32";

  if (isWin32) {
    try {
      fs.mkdirSync(workTempDir, { recursive: true });
      sweepStaleOcrTempFiles(workTempDir);
    } catch {
      // non-fatal; checked again before writing temp files
    }
  }

  let proc: childProcess.ChildProcessWithoutNullStreams | null = null;
  let bootPromise: Promise<void> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let availableLanguages: string[] | null = null;
  let lastError: string | undefined;
  let nextReqId = 0;
  let activeRequest: PendingRequest | null = null;
  let disposed = false;

  function clearIdleTimer(): void {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function scheduleIdleShutdown(): void {
    clearIdleTimer();
    if (disposed || !proc) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (activeRequest) return;
      shutdownWorker();
    }, idleShutdownMs);
  }

  function failActiveRequest(err: Error): void {
    const pending = activeRequest;
    if (!pending) return;
    activeRequest = null;
    clearTimeout(pending.timer);
    pending.cleanupAbort?.();
    pending.reject(err);
  }

  function shutdownWorker(reasonError?: Error): void {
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
          target.stdin.write(encodeLengthPrefixedFrame({ cmd: "quit" }));
        }
      } catch {
        // ignore pipe errors during shutdown
      }
      try {
        target.kill();
      } catch {
        // ignore
      }
    }
  }

  function isSupported(): boolean {
    return isWin32 && !disposed && fs.existsSync(options.scriptPath);
  }

  function ensureWorkerStarted(): Promise<void> {
    if (!isSupported()) {
      return Promise.reject(new Error("Windows OCR worker is not available on this platform"));
    }
    if (proc && !proc.killed && availableLanguages !== null) {
      return Promise.resolve();
    }
    if (bootPromise) {
      return bootPromise;
    }

    bootPromise = new Promise<void>((resolve, reject) => {
      let bootSettled = false;
      const bootTimer = setTimeout(() => {
        if (bootSettled) return;
        bootSettled = true;
        const err = new Error("Windows OCR worker boot timed out");
        lastError = err.message;
        shutdownWorker(err);
        reject(err);
      }, WIN_OCR_BOOT_TIMEOUT_MS);

      let child: childProcess.ChildProcessWithoutNullStreams;
      try {
        child = childProcess.spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            options.scriptPath,
          ],
          {
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
            shell: false,
          }
        );
      } catch (err) {
        clearTimeout(bootTimer);
        bootSettled = true;
        const spawnErr = err instanceof Error ? err : new Error(String(err));
        lastError = spawnErr.message;
        bootPromise = null;
        reject(spawnErr);
        return;
      }

      proc = child;
      const decoder = createLengthPrefixedFrameDecoder(
        (raw) => {
          const msg = (raw && typeof raw === "object" ? raw : {}) as WorkerMessage;
          if (msg.type === "ready") {
            const langs = Array.isArray(msg.languages)
              ? msg.languages.filter((x): x is string => typeof x === "string")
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
                text: postProcessWindowsOcrText(rawText, lang),
              });
            } else {
              const errCode = typeof msg.error === "string" ? msg.error : "WIN_OCR_ERROR";
              pending.reject(new Error(errCode));
            }
          }
        },
        (protoErr) => {
          lastError = protoErr.message;
          shutdownWorker(protoErr);
          if (!bootSettled) {
            bootSettled = true;
            clearTimeout(bootTimer);
            reject(protoErr);
          }
        }
      );

      child.stdout.on("data", (chunk: Buffer) => {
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

  async function getLanguageStatus(probeIfUnchecked = true): Promise<WindowsOcrLanguageStatus> {
    if (!isSupported()) {
      return buildWindowsOcrLanguageStatus([], false, true, "Windows OCR is available on Windows only");
    }
    if (availableLanguages === null && probeIfUnchecked) {
      try {
        await ensureWorkerStarted();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return buildWindowsOcrLanguageStatus([], true, true, msg);
      }
    }
    return buildWindowsOcrLanguageStatus(
      availableLanguages ?? [],
      true,
      availableLanguages !== null,
      lastError
    );
  }

  async function recognize(
    imageBuffer: Buffer,
    ext: "png" | "jpg",
    langTag: string,
    signal?: AbortSignal
  ): Promise<WindowsOcrRecognizeResult> {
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
    const tempFile = path.join(workTempDir, `${OCR_TEMP_FILE_PREFIX}${crypto.randomUUID()}.${ext}`);
    fs.writeFileSync(tempFile, imageBuffer);

    try {
      const id = ++nextReqId;
      return await new Promise<WindowsOcrRecognizeResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          const timeoutErr = new Error("WIN_OCR_TIMEOUT");
          shutdownWorker(timeoutErr);
        }, requestTimeoutMs);

        let cleanupAbort: (() => void) | undefined;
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
          proc!.stdin.write(
            encodeLengthPrefixedFrame({
              cmd: "ocr",
              id,
              filePath: tempFile,
              lang: langTag,
            })
          );
        } catch (writeErr) {
          const err = writeErr instanceof Error ? writeErr : new Error(String(writeErr));
          shutdownWorker(err);
        }
      });
    } finally {
      try {
        fs.rmSync(tempFile, { force: true });
      } catch {
        // ignore transient delete errors; swept on next startup
      }
      scheduleIdleShutdown();
    }
  }

  function dispose(): void {
    disposed = true;
    const err = new Error("Windows OCR worker disposed");
    err.name = "AbortError";
    shutdownWorker(err);
    sweepStaleOcrTempFiles(workTempDir);
  }

  return {
    isSupported,
    getCachedLanguages: () => (availableLanguages ? [...availableLanguages] : null),
    getLanguageStatus,
    recognize,
    dispose,
  };
}
