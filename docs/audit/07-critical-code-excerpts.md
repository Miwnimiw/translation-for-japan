# 07 — Critical Code Excerpts (Verbatim)

- **Commit:** `d89b99661c8683ab11ecb665efddfe40c50a4989` (`d89b996`)
- **Working tree (pre-audit):** clean (`git status --short` empty before creating `docs/audit/`)
- **Date:** `2026-12-02`
- **Package:** `kotoba-japanese-english-translator@1.0.1`

All blocks below are verbatim from the working tree at commit `d89b996`, each ≤ 80 lines, with zero secrets.

---

## 1. Hotkey Registration (`electron/main.ts`)
*Why it matters:* Entry point for `Ctrl+Shift+E`; shows global accelerator registration, conflict fallback, and direct invocation of `triggerScreenCapture()`.

```ts
// electron/main.ts:489-511
let registeredShortcut: string | null = null;

function registerShortcut(): void {
  const shortcut = loadSettings().shortcut || DEFAULT_SETTINGS.shortcut;
  if (registeredShortcut) globalShortcut.unregister(registeredShortcut);
  registeredShortcut = null;

  try {
    shortcutRegistered = globalShortcut.register(shortcut, () => {
      triggerScreenCapture();
    });
  } catch (err) {
    console.error("[Kotoba] Invalid shortcut:", shortcut, err);
    shortcutRegistered = false;
  }

  if (shortcutRegistered) {
    registeredShortcut = shortcut;
  } else {
    console.warn(`[Kotoba] Could not register shortcut: ${shortcut} (in use by another app?)`);
    tray?.setToolTip(`Kotoba Translator — shortcut ${shortcut} unavailable`);
  }
}
```

---

## 2. Screen Capture Pre-Overlay Blocking Sequence (`electron/main.ts`)
*Why it matters:* Contains three primary Phase 1 time sinks — fixed 250 ms sleep after `hide()`, full physical `desktopCapturer.getSources` across all screens, and synchronous main-thread full-screen PNG `toDataURL()` (F-002, F-003, F-007, F-011).

```ts
// electron/main.ts:528-565
async function triggerScreenCapture(): Promise<void> {
  if (captureInProgress) {
    overlayWindow?.focus();
    return;
  }
  captureInProgress = true;

  try {
    // Hide Kotoba itself so it does not appear in the screenshot.
    hiddenForCapture = false;
    if (mainWindow && mainWindow.isVisible() && !mainWindow.isMinimized()) {
      hiddenForCapture = true;
      mainWindow.hide();
      await new Promise((r) => setTimeout(r, 250));
    }

    // Capture the display under the mouse cursor at full physical resolution.
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const scale = display.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: {
        width: Math.round(display.size.width * scale),
        height: Math.round(display.size.height * scale),
      },
    });
    if (!sources.length) throw new Error("ไม่พบหน้าจอสำหรับจับภาพ (no screen sources available)");

    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    if (source.thumbnail.isEmpty()) {
      throw new Error("Windows ไม่อนุญาตให้จับภาพหน้าจอ (empty screenshot)");
    }
    const imageDataURL = source.thumbnail.toDataURL();

    if (overlayWindow) {
      overlayWindow.destroy();
      overlayWindow = null;
    }
```

---

## 3. Overlay `BrowserWindow` Creation, Show & Close (`electron/main.ts`)
*Why it matters:* Cold-spawns a brand-new sandboxed `BrowserWindow` + `loadFile(OVERLAY_HTML)` on every activation and calls `show()` before the renderer decodes `imageDataURL`; also misses `restoreAfterCapture()` in `on("closed")` (F-001, F-010, F-012).

```ts
// electron/main.ts:567-609
    const { x, y, width, height } = display.bounds;
    overlayWindow = new BrowserWindow({
      x,
      y,
      width,
      height,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      fullscreen: false,
      hasShadow: false,
      enableLargerThanScreen: true,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: path.join(__dirname, "overlay-preload.js"),
      },
    });

    overlayWindow.setAlwaysOnTop(true, "screen-saver");
    overlayWindow.setBounds({ x, y, width, height });
    await overlayWindow.loadFile(OVERLAY_HTML);
    overlayWindow.webContents.send("screenshot-ready", imageDataURL);
    overlayWindow.show();
    overlayWindow.focus();

    overlayWindow.on("closed", () => {
      overlayWindow = null;
      captureInProgress = false;
    });
  } catch (err) {
    console.error("[Kotoba] Screen capture error:", err);
    overlayWindow?.destroy();
    overlayWindow = null;
    restoreAfterCapture();
    notifyCaptureError(err instanceof Error ? err.message : String(err));
  }
}
```

---

## 4. Handoff Delivery & Capture IPC Handlers (`electron/main.ts`)
*Why it matters:* Shows `overlayWindow.destroy()` on every select/cancel, the one-shot `pendingOcrImage` buffer, and why OCR waits for `showMainWindow()` + route navigation before starting (F-001, F-006, F-012).

```ts
// electron/main.ts:612-626
function deliverPendingOcrImage(): void {
  if (!mainWindow) {
    const win = createMainWindow();
    win.loadURL(`${NEXT_URL}/ocr`);
    return;
  }
  showMainWindow();
  const current = mainWindow.webContents.getURL();
  if (!isAppUrl(current)) return; // still booting; /ocr will pick it up when opened
  if (new URL(current).pathname === "/ocr") {
    mainWindow.webContents.send("ocr-image-ready");
  } else {
    mainWindow.webContents.send("navigate-to", "/ocr");
  }
}
```

```ts
// electron/main.ts:657-684
function setupIPC(): void {
  // Overlay → Main: region selected
  ipcMain.on("region-selected", (event, croppedDataURL: string) => {
    if (!fromOverlay(event)) return;
    if (typeof croppedDataURL !== "string" || !croppedDataURL.startsWith("data:image/")) return;
    overlayWindow?.destroy();
    overlayWindow = null;
    captureInProgress = false;
    hiddenForCapture = false;
    pendingOcrImage = croppedDataURL;
    deliverPendingOcrImage();
  });

  // Overlay → Main: cancelled
  ipcMain.on("overlay-cancel", (event) => {
    if (!fromOverlay(event)) return;
    overlayWindow?.destroy();
    overlayWindow = null;
    restoreAfterCapture();
  });

  // Renderer → Main: take the captured image (one-shot)
  ipcMain.handle("consume-pending-ocr-image", (event) => {
    if (!fromApp(event)) return null;
    const img = pendingOcrImage;
    pendingOcrImage = null;
    return img;
  });
```

---

## 5. Overlay Preload API (`electron/overlay-preload.ts`)
*Why it matters:* Note `ipcRenderer.once("screenshot-ready", ...)` at L17 — Phase 1 window reuse MUST switch to `ipcRenderer.on` (or replace with a coordinate-only protocol).

```ts
// electron/overlay-preload.ts:1-23
import { contextBridge, ipcRenderer } from "electron";

// Overlay preload: exposes minimal API for the selection overlay window
contextBridge.exposeInMainWorld("overlayAPI", {
  /** Send cropped region image back to main process */
  sendRegion: (croppedDataURL: string): void => {
    ipcRenderer.send("region-selected", croppedDataURL);
  },

  /** Cancel overlay */
  cancel: (): void => {
    ipcRenderer.send("overlay-cancel");
  },

  /** Listen for the screenshot to be ready */
  onScreenshotReady: (callback: (dataURL: string) => void): void => {
    ipcRenderer.once(
      "screenshot-ready",
      (_event: Electron.IpcRendererEvent, dataURL: string) => callback(dataURL)
    );
  },
});
```

---

## 6. Overlay Screenshot Decode, Selection & Crop (`electron/overlay.html`)
*Why it matters:* Decodes full-screen PNG via `new Image()`, requires an extra confirm click/`Enter` after `mouseup`, and exports an unclamped lossless PNG Base64 data URL (F-002, F-004, F-008, F-011).

```js
// electron/overlay.html:143-158
      // ── Receive screenshot from main ──────────────────────────────────────
      window.overlayAPI.onScreenshotReady((dataURL) => {
        if (isFinalized) return;
        releaseImage(screenshotImg);
        screenshotImg = null;
        const img = new Image();
        img.onload = () => {
          if (isFinalized) {
            releaseImage(img);
            return;
          }
          screenshotImg = img;
          draw();
        };
        img.src = dataURL;
      });
```

```js
// electron/overlay.html:246-292
      // ── Mouse Events ──────────────────────────────────────────────────────
      canvas.addEventListener("mousedown", (e) => {
        isDragging = true;
        hasSelection = false;
        confirmBtn.style.display = "none";
        startX = e.clientX;
        startY = e.clientY;
        endX = e.clientX;
        endY = e.clientY;
        draw();
      });

      canvas.addEventListener("mousemove", (e) => {
        if (!isDragging) return;
        endX = e.clientX;
        endY = e.clientY;
        draw();
      });

      canvas.addEventListener("mouseup", (e) => {
        if (!isDragging) return;
        isDragging = false;
        endX = e.clientX;
        endY = e.clientY;
        const rect = getRect();
        if (rect.w > 10 && rect.h > 10) {
          hasSelection = true;
        }
        draw();
      });

      // ── Keyboard ──────────────────────────────────────────────────────────
      function cancelCapture() {
        if (isFinalized) return;
        isFinalized = true;
        releaseOverlayResources(null);
        window.overlayAPI.cancel();
      }

      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          cancelCapture();
        }
        if (e.key === "Enter" && hasSelection) {
          confirmCapture();
        }
      });
```

```js
// electron/overlay.html:294-329
      // ── Confirm Capture ───────────────────────────────────────────────────
      confirmBtn.addEventListener("click", confirmCapture);

      function confirmCapture() {
        if (isFinalized) return;
        const rect = getRect();
        if (rect.w <= 0 || rect.h <= 0) return;
        isFinalized = true;

        // Crop from screenshot image at full physical resolution (sharper OCR on HiDPI)
        const scaleX = screenshotImg ? screenshotImg.width / canvas.width : 1;
        const scaleY = screenshotImg ? screenshotImg.height / canvas.height : 1;
        const offscreen = document.createElement("canvas");
        offscreen.width = Math.max(1, Math.round(rect.w * scaleX));
        offscreen.height = Math.max(1, Math.round(rect.h * scaleY));
        const octx = offscreen.getContext("2d");

        if (screenshotImg && octx) {
          // Map canvas coords → screenshot coords
          octx.drawImage(
            screenshotImg,
            rect.x * scaleX,
            rect.y * scaleY,
            rect.w * scaleX,
            rect.h * scaleY,
            0,
            0,
            offscreen.width,
            offscreen.height
          );
        }

        const croppedDataURL = offscreen.toDataURL("image/png");
        releaseOverlayResources(offscreen);
        window.overlayAPI.sendRegion(croppedDataURL);
      }
```

---

## 7. `/ocr` Capture Pickup & OCR Submit (`app/ocr/page.tsx`)
*Why it matters:* Shows why OCR waits for `/ocr` mount, converts `dataURL -> fetch -> Blob -> FormData`, discards the crop image after completion, and handles React Strict Mode & `AbortController` (F-006, F-013).

```tsx
// app/ocr/page.tsx:269-346
  useEffect(() => {
    const api = typeof window !== "undefined" ? window.electronAPI : undefined;
    if (!api?.consumePendingOcrImage) return;

    async function processPendingCapture() {
      // Note: no "disposed" check here — in React Strict Mode the first effect
      // run may take the image just before its cleanup, and it must not be lost.
      const dataURL = await api!.consumePendingOcrImage();
      if (!dataURL || typeof dataURL !== "string" || !dataURL.startsWith("data:image/")) {
        return;
      }
      if (!isMountedRef.current) return;

      const { requestId, controller } = beginOcrRequest();
      setIsOcrLoading(true);
      setOcrError(null);

      try {
        // Convert dataURL → Blob → FormData → /api/ocr
        const res = await fetch(dataURL);
        const blob = await res.blob();
        if (!isCurrentOcrRequest(requestId, controller)) return;

        const formData = new FormData();
        formData.append("image", blob, "electron-screen-capture.png");

        const ocrRes = await fetch("/api/ocr", {
          method: "POST",
          body: formData,
          signal: controller.signal,
        });
        if (!isCurrentOcrRequest(requestId, controller)) return;

        const data = await ocrRes.json();
        if (!isCurrentOcrRequest(requestId, controller)) return;

        if (!ocrRes.ok) {
          throw new Error(data.error?.message || data.error || "อ่านข้อความไม่สำเร็จ");
        }

        const extracted = String(data.text || "").trim();
        if (!extracted) {
          throw new Error("ไม่พบข้อความที่อ่านได้ในพื้นที่ที่เลือก กรุณาลองเลือกพื้นที่ใหม่");
        }

        if (!isCurrentOcrRequest(requestId, controller)) return;
        setText(extracted);
        setModalText(extracted);
      } catch (err) {
        if (isAbortError(err, controller) || !isCurrentOcrRequest(requestId, controller)) {
          return;
        }
        setOcrError(err instanceof Error ? err.message : "เกิดข้อผิดพลาดในการอ่านข้อความ");
      } finally {
        if (ocrRequestIdRef.current === requestId) {
          ocrAbortControllerRef.current = null;
          if (isMountedRef.current) {
            setIsOcrLoading(false);
          }
        }
      }
    }

    // A capture may already be waiting (we were navigated here to handle it).
    processPendingCapture();
    const offReady = api.onOcrImageReady(() => {
      processPendingCapture();
    });
    const offError = api.onCaptureError((message) => {
      if (!isMountedRef.current) return;
      setOcrError(`จับภาพหน้าจอไม่สำเร็จ: ${message}`);
    });

    return () => {
      offReady();
      offError();
    };
  }, [beginOcrRequest, isCurrentOcrRequest]);
```

---

## 8. `/api/ocr` Route Handler (`app/api/ocr/route.ts`)
*Why it matters:* Enforces multipart/MIME/8 MB validation, converts uploaded `File -> ArrayBuffer -> Buffer -> Base64` (third encoding in the chain), passes `req.signal` & `imageBuffer` into `extractTextFromImage`, and maps errors to HTTP status + `Retry-After` (F-006).

```ts
// app/api/ocr/route.ts:9-85
export const runtime = "nodejs";

const ALLOWED_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
const MAX_FILE_BYTES = 8 * 1024 * 1024; // 8MB

export async function POST(req: NextRequest) {
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    recordRequestValidationFailure("ocr", 400, "invalid_request");
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INVALID_REQUEST",
          message: "คำขอไม่ถูกต้อง (ต้องส่งข้อมูลเป็น multipart/form-data)",
        },
        message: "คำขอไม่ถูกต้อง",
      },
      { status: 400 }
    );
  }

  const file = formData.get("image");

  if (!(file instanceof File)) {
    recordRequestValidationFailure("ocr", 400, "missing_image");
    return NextResponse.json(
      {
        success: false,
        error: { code: "MISSING_IMAGE", message: "กรุณาอัปโหลดหรือเลือกรูปภาพ" },
        message: "กรุณาอัปโหลดหรือเลือกรูปภาพ",
      },
      { status: 400 }
    );
  }

  if (!ALLOWED_TYPES.includes(file.type)) {
    recordRequestValidationFailure("ocr", 400, "unsupported_type");
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "UNSUPPORTED_TYPE",
          message: "รองรับเฉพาะไฟล์รูปภาพ JPG, JPEG, PNG และ WEBP เท่านั้น",
        },
        message: "รองรับเฉพาะไฟล์รูปภาพ JPG, JPEG, PNG และ WEBP เท่านั้น",
      },
      { status: 400 }
    );
  }

  if (file.size > MAX_FILE_BYTES) {
    recordRequestValidationFailure("ocr", 400, "file_too_large");
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "FILE_TOO_LARGE",
          message: "ไฟล์รูปภาพมีขนาดใหญ่เกินไป (สูงสุด 8MB)",
        },
        message: "ไฟล์รูปภาพมีขนาดใหญ่เกินไป (สูงสุด 8MB)",
      },
      { status: 400 }
    );
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const imageBuffer = Buffer.from(arrayBuffer);
    const base64Data = imageBuffer.toString("base64");
    const text = await extractTextFromImage(base64Data, file.type, {
      signal: req.signal,
      imageBuffer,
    });
```

```ts
// app/api/ocr/route.ts:86-151
    if (!text || text.trim().length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "NO_TEXT_FOUND",
            message: "ไม่พบข้อความที่อ่านได้ในพื้นที่นี้ ข้อความอาจไม่ชัดเจนหรือไม่มีตัวหนังสือ",
          },
          message: "ไม่พบข้อความที่อ่านได้ในพื้นที่นี้",
        },
        { status: 422 }
      );
    }

    return NextResponse.json({
      success: true,
      text: text.trim(),
    });
  } catch (err) {
    if (req.signal.aborted) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "REQUEST_ABORTED",
            message: "คำขอถูกยกเลิกแล้ว",
          },
          message: "คำขอถูกยกเลิกแล้ว",
        },
        { status: 499 }
      );
    }

    const classification = classifyGeminiError(err);

    if (classification.category !== "ABORTED") {
      logGeminiError({
        task: "ocr",
        classification,
      });
    }

    const retryAfterSeconds = classification.retryAfterSeconds;
    const headers: Record<string, string> = {};
    if (retryAfterSeconds !== undefined) {
      headers["Retry-After"] = String(retryAfterSeconds);
    }

    return NextResponse.json(
      {
        success: false,
        error: {
          code: classification.code,
          message: classification.userMessage,
          ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        },
        message: classification.userMessage,
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      },
      {
        status: classification.httpStatus,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      }
    );
  }
}
```

---

## 9. Gemini Engine: Imports, Constants, Cache/Dedupe Entry, Model & OCR (`lib/gemini.ts`)
*Why it matters:* Defines `GEMINI_MODEL`, queue/retry/cache constants, the shared `executeSmartGeminiTask` coordinator, `getGeminiModel`, `OCR_SYSTEM_PROMPT`, and the untuned `extractTextFromImage()` call (F-005, F-009, F-020).

```ts
// lib/gemini.ts:1-46
import { createHash } from "node:crypto";
import { GoogleGenerativeAI, SchemaType, UsageMetadata } from "@google/generative-ai";
import { SourceLanguage, TranslationResult } from "./types";
import {
  MAX_CONTEXT_SENTENCE_LENGTH,
  MAX_CONTEXT_SENTENCES,
  ModelTranslationOutput,
  ModelTranslationOutputSchema,
  SourceLanguageChoiceType,
} from "./schemas";
import {
  DEFAULT_MAX_RETRIES,
  GeminiRateLimiterStore,
  GeminiRateLimiterTelemetry,
  InvalidQuotaConfigError,
  LocalRateLimitReason,
  MAX_ALLOWED_RETRIES,
  QuotaConfig,
  QuotaPartitionScope,
  QuotaPartitionStats,
  RateLimitReservationHandle,
  RateLimitReserveResult,
  ReadOnlyQuotaPartitionDiagnostics,
  ReadOnlyRateLimiterDiagnostics,
  ReadOnlyTokenReconciliationTelemetry,
  RpdWindowMode,
  TokenBudgetEstimate,
  createInitialRateLimiterStore,
  ensureRateLimiterStoreInPlace,
  estimateTaskTokenBudget,
  estimateTextTokens,
  getRateLimiterTelemetrySnapshot,
  inspectRateLimitAvailability,
  isRateLimiterStoreLike,
  isRateLimiterStoreQrl4Ready,
  peekRateLimiterDiagnostics,
  readQuotaConfig,
  readQuotaConfigSafe,
  recordLocalRateLimitRejection,
  recordLocalRateLimitWait,
  recordPartitionOutboundSuccess,
  recordTransientRateLimitCooldownWithMeta,
  resolveQuotaPartition,
  tryReserveRateBudget,
} from "./gemini-rate-limiter";
```

```ts
// lib/gemini.ts:87-105
// Server-only. Never import this file from a "use client" component.
export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
export const DEFAULT_TIMEOUT_MS = 25000; // 25 seconds timeout
export const DEFAULT_STATUS_TIMEOUT_MS = 10000; // 10 seconds timeout for connectivity probe
export const MAX_QUEUE_WAIT_MS = 15000; // 15 seconds max queue wait
export const STATUS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes status cache TTL
export const GEMINI_RUNTIME_STATE_VERSION = "qrl3-v1";
export const GEMINI_TELEMETRY_SCHEMA_VERSION = "qrl4-v1";
export const DIAGNOSTIC_EVENT_BUFFER_CAPACITY = 200;

const SCHEMA_CACHE_VERSION = "scm4-v1";
const MAX_CONCURRENT_REQUESTS = 2;
const MAX_QUEUE_SIZE = 20;
const MAX_RETRIES = DEFAULT_MAX_RETRIES;
const RETRY_BASE_DELAY_MS = 1000;
const RETRY_JITTER_MS = 400;
export const MAX_BACKOFF_MS = 10000; // 10 seconds hard ceiling for any single retry wait
const MAX_PROVIDER_RETRY_DELAY_MS = 24 * 60 * 60 * 1000; // 24h sanity cap for parsed RetryInfo
```

```ts
// lib/gemini.ts:1340-1354
function createFreshRuntimeState(): KotobaGeminiRuntimeState {
  return {
    version: GEMINI_RUNTIME_STATE_VERSION,
    activeConcurrency: 0,
    waitQueue: [],
    inFlightRequests: new Map<string, InFlightEntry<unknown>>(),
    translationCache: new BoundedLruCache<ModelTranslationOutput>(200, 60 * 60 * 1000),
    vocabularyCache: new BoundedLruCache<TranslationResult>(200, 60 * 60 * 1000),
    ocrCache: new BoundedLruCache<string>(50, 30 * 60 * 1000),
    statusCache: null,
    rateLimiter: createInitialRateLimiterStore(),
    telemetry: createInitialTelemetry(),
    observability: createInitialQrl4Observability(),
  };
}
```

```ts
// lib/gemini.ts:3641-3715
async function executeSmartGeminiTask<T>(params: {
  task: Exclude<GeminiTaskKind, "status">;
  cacheKey: string;
  cache: CacheStore<T>;
  shouldCache?: (value: T) => boolean;
  callerSignal?: AbortSignal;
  queueWaitMs?: number;
  maxRateWaitMs?: number;
  modelName?: string;
  tokenEstimate?: TokenBudgetEstimate;
  execute: (sharedSignal: AbortSignal, reservation: RateLimitReservationHandle) => Promise<T>;
}): Promise<T> {
  const {
    task,
    cacheKey,
    cache,
    shouldCache,
    callerSignal,
    queueWaitMs,
    maxRateWaitMs,
    modelName,
    tokenEstimate,
    execute,
  } = params;
  const state = getRuntimeState();
  const obs = getObservabilityState(state);
  const startedAtMono = performance.now();

  state.telemetry.totalRequests += 1;
  state.telemetry.tasks[task] += 1;
  obs.lifecycle.requestsReceived += 1;

  if (callerSignal?.aborted) {
    state.telemetry.abortedRequests += 1;
    recordTerminalRequestOutcome(state, {
      task,
      startedAtMono,
      outcome: "aborted",
      postDispatchAbort: false,
    });
    throw new GeminiAbortError();
  }

  obs.lifecycle.cacheChecked += 1;
  const cachedValue = cache.get(cacheKey);
  if (cachedValue !== undefined) {
    state.telemetry.cacheHits += 1;
    obs.lifecycle.cacheHits += 1;
    recordTerminalRequestOutcome(state, {
      task,
      startedAtMono,
      outcome: "success",
      successSource: "cache",
    });
    return cachedValue;
  }
  obs.lifecycle.cacheMisses += 1;

  return runInFlightDeduplicated({
    task,
    startedAtMono,
    cacheKey,
    callerSignal,
    queueWaitMs,
    maxRateWaitMs,
    modelName,
    estimatedInputTokens: tokenEstimate?.estimatedInputTokens,
    onSuccess: (value) => {
      if (!shouldCache || shouldCache(value)) {
        cache.set(cacheKey, value);
      }
    },
    execute,
  });
}
```

```ts
// lib/gemini.ts:3717-3738
export function getClient() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    throw new GeminiConfigError(
      "GEMINI_API_KEY is not set. Add it to .env.local and restart the dev server."
    );
  }
  return new GoogleGenerativeAI(key);
}

export function getGeminiModel(options?: {
  modelName?: string;
  systemInstruction?: string;
  generationConfig?: Record<string, unknown>;
}) {
  const genAI = getClient();
  return genAI.getGenerativeModel({
    model: options?.modelName || GEMINI_MODEL,
    systemInstruction: options?.systemInstruction,
    generationConfig: options?.generationConfig,
  });
}
```

```ts
// lib/gemini.ts:4240-4310
const OCR_SYSTEM_PROMPT = `You are a precision Optical Character Recognition (OCR) engine.
Your task is to transcribe all visible text from the image region with maximum fidelity.

Rules:
1. Accurately transcribe Japanese (Kanji, Hiragana, Katakana), English, and Thai characters.
2. Preserve original line breaks, paragraph structure, spacing, and punctuation marks exactly as they appear.
3. DO NOT translate the text into Thai or any other language.
4. DO NOT summarize, correct, rephrase, or add any notes, headers, or markdown formatting fences.
5. If the image contains no readable text or is unclear, respond with an empty string. Never guess, invent, or hallucinate words.
6. Output ONLY the raw transcribed text.`;

export async function extractTextFromImage(
  base64Data: string,
  mimeType: string,
  optionsOrTimeout: number | GeminiRequestOptions = DEFAULT_TIMEOUT_MS
): Promise<string> {
  const { timeoutMs, queueWaitMs, maxRateWaitMs, modelName, signal, imageBuffer } =
    resolveRequestOptions(optionsOrTimeout);
  const effectiveModel = modelName || GEMINI_MODEL;
  const imagePayloadHash = createHash("sha256")
    .update(imageBuffer ?? base64Data)
    .digest("hex");
  const cacheKey = createDeterministicKey([
    "ocr",
    effectiveModel,
    mimeType,
    imagePayloadHash,
  ]);
  const safeQuotaConfig = readQuotaConfigSafe();
  const tokenEstimate = estimateTaskTokenBudget({
    task: "ocr",
    promptText: OCR_SYSTEM_PROMPT,
    imageBuffer,
    base64Data,
    ocrFallbackInputTokens: safeQuotaConfig?.ocrFallbackInputTokens ?? null,
  });

  return executeSmartGeminiTask({
    task: "ocr",
    cacheKey,
    cache: getRuntimeState().ocrCache,
    shouldCache: (text) => typeof text === "string" && text.trim().length > 0,
    callerSignal: signal,
    queueWaitMs,
    maxRateWaitMs,
    modelName: effectiveModel,
    tokenEstimate,
    execute: async (sharedSignal, reservation) => {
      const model = getGeminiModel({ modelName: effectiveModel });

      reservation.markDispatched();
      const result = await withTimeout(
        (attemptSignal) =>
          model.generateContent(
            [
              { text: OCR_SYSTEM_PROMPT },
              { inlineData: { data: base64Data, mimeType } },
            ],
            { signal: attemptSignal }
          ),
        timeoutMs,
        "ระบบ OCR Gemini",
        sharedSignal
      );

      recordUsageMetadata(result.response.usageMetadata);
      reservation.reconcileActual(result.response.usageMetadata);
      return result.response.text().trim();
    },
  });
}
```

---

## 10. Packaging Config & Build Scripts (`electron-builder.json`, `package.json`)
*Why it matters:* Shows ASAR vs `extraResources` boundaries (critical when bundling a Phase 3 local Windows OCR helper binary/script), `.env*` exclusions, and exact build commands.

```json
// electron-builder.json:1-64
{
  "appId": "com.kotoba.translator",
  "productName": "Kotoba",
  "copyright": "Copyright © 2026",
  "asar": true,
  "directories": {
    "output": "dist-electron",
    "buildResources": "electron/icons"
  },
  "files": [
    "electron/dist/**",
    "electron/overlay.html",
    "electron/icons/**",
    "package.json",
    "!node_modules/**",
    "!.env*",
    "!**/.env*",
    "!Kotoba-Data/**",
    "!**/Kotoba-Data/**",
    "!Kotoba-Dev/**",
    "!**/Kotoba-Dev/**",
    "!Kotoba-Preview/**",
    "!**/Kotoba-Preview/**",
    "!**/Local Storage/**",
    "!**/IndexedDB/**",
    "!**/gemini-key.bin",
    "!**/settings.json",
    "!**/migration.json",
    "!**/profile-meta.json",
    "!**/smoke-test.json"
  ],
  "extraResources": [
    {
      "from": ".next/standalone",
      "to": "app-server",
      "filter": [
        "**/*",
        "!.env*",
        "!**/.env*",
        "!Kotoba-Data/**",
        "!**/Kotoba-Data/**",
        "!Kotoba-Dev/**",
        "!**/Kotoba-Dev/**",
        "!Kotoba-Preview/**",
        "!**/Kotoba-Preview/**",
        "!**/Local Storage/**",
        "!**/IndexedDB/**",
        "!**/gemini-key.bin",
        "!**/settings.json",
        "!**/migration.json",
        "!**/profile-meta.json",
        "!**/smoke-test.json"
      ]
    },
    {
      "from": ".next/standalone/node_modules",
      "to": "app-server/node_modules",
      "filter": [
        "**/*",
        "!.env*",
        "!**/.env*"
      ]
    }
  ],
```

```json
// electron-builder.json:65-98
  "win": {
    "icon": "electron/icons/icon.ico",
    "target": [
      {
        "target": "nsis",
        "arch": ["x64"]
      },
      {
        "target": "portable",
        "arch": ["x64"]
      }
    ]
  },
  "nsis": {
    "artifactName": "Kotoba-Setup.exe",
    "oneClick": false,
    "perMachine": false,
    "allowToChangeInstallationDirectory": true,
    "deleteAppDataOnUninstall": false,
    "installerIcon": "electron/icons/icon.ico",
    "uninstallerIcon": "electron/icons/icon.ico",
    "createDesktopShortcut": true,
    "createStartMenuShortcut": true,
    "shortcutName": "Kotoba"
  },
  "portable": {
    "artifactName": "Kotoba-Portable.exe"
  },
  "mac": {
    "target": "dmg",
    "icon": "electron/icons/icon.icns",
    "category": "public.app-category.education"
  }
}
```

```json
// package.json:1-42
{
  "name": "kotoba-japanese-english-translator",
  "version": "1.0.1",
  "private": true,
  "main": "electron/dist/main.js",
  "scripts": {
    "dev": "next dev",
    "build": "next build && node scripts/prepare-standalone.mjs",
    "start": "next start",
    "lint": "next lint",
    "electron:compile": "tsc -p electron/tsconfig.json",
    "electron:dev": "npm run electron:compile && concurrently --kill-others --kill-others-on-fail \"next dev -p 3399\" \"wait-on http://localhost:3399 && cross-env NODE_ENV=development node scripts/launch-electron-sanitized.cjs\"",
    "electron:build": "npm run build && npm run electron:compile && electron-builder && node scripts/collect-release.mjs",
    "electron:preview": "npm run electron:compile && node scripts/launch-electron-sanitized.cjs",
    "dist:win": "npm run build && npm run electron:compile && electron-builder --win nsis && node scripts/collect-release.mjs",
    "dist:portable": "npm run build && npm run electron:compile && electron-builder --win portable && node scripts/collect-release.mjs"
  },
  "dependencies": {
    "@google/generative-ai": "^0.21.0",
    "lucide-react": "^0.454.0",
    "next": "14.2.15",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "zod": "^4.6.7"
  },
  "devDependencies": {
    "@types/node": "^20",
    "@types/react": "^18",
    "@types/react-dom": "^18",
    "autoprefixer": "^10.4.20",
    "concurrently": "^10.0.7",
    "cross-env": "^10.1.0",
    "electron": "^45.3.0",
    "electron-builder": "^26.18.0",
    "eslint": "^8",
    "eslint-config-next": "14.2.15",
    "postcss": "^8.4.47",
    "tailwindcss": "^3.4.13",
    "typescript": "^5",
    "wait-on": "^9.5.1"
  }
}
```
