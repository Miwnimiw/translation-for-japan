import { BrowserWindow, screen } from "electron";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  DEFAULT_STABILITY_MS,
  DEFAULT_WATCH_INTERVAL_MS,
  combineRegionSignatures,
  createOcrWatchStateMachine,
} from "./ocr-watch-engine";
import { RoiCaptureWorker } from "./roi-capture";
import { isBoundsVisibleOnAnyDisplay, ScreenOverlayBounds } from "./screen-overlay";

export type ScreenOcrWatchMode = "windows" | "auto" | "gemini" | "local-ocr";
export type ScreenOcrWatchStatus = "idle" | "watching" | "settling" | "ocr" | "error";

export interface PinnedOcrRegion {
  id: string;
  label: string;
  bounds: ScreenOverlayBounds;
  enabled: boolean;
}

export interface ScreenOcrWatchConfig {
  ocrMode: ScreenOcrWatchMode;
  language: "Japanese" | "English";
  intervalMs: number;
  stabilityMs: number;
  enhanceContrast: boolean;
  localOcrUrl: string;
}

export interface ScreenOcrLatestSnapshot {
  base64: string;
  width: number;
  height: number;
  capturedAt: number;
}

export interface ScreenOcrWatchState extends ScreenOcrWatchConfig {
  running: boolean;
  framesVisible: boolean;
  status: ScreenOcrWatchStatus;
  regions: PinnedOcrRegion[];
  lastOcrMs: number | null;
  lastEngine: "windows" | "gemini" | "local-ocr" | null;
  lastTextPreview: string | null;
  hasLatestSnapshot: boolean;
  error: string | null;
}

export interface ScreenOcrWatchTextEvent {
  text: string;
  engine: "windows" | "gemini" | "local-ocr";
  ocrMs: number;
  regionCount: number;
  forced: boolean;
}

export interface ScreenOcrWatchManagerDeps {
  userDataDir: string;
  preloadPath: string;
  nextUrl: string;
  isAppUrl: (url: string) => boolean;
  roiCapture: RoiCaptureWorker;
  recognizePng: (
    pngBuffer: Buffer,
    width: number,
    height: number,
    config: ScreenOcrWatchConfig,
    signal: AbortSignal
  ) => Promise<{ text: string; engine: "windows" | "gemini" | "local-ocr" }>;
  onStateChanged: (state: ScreenOcrWatchState) => void;
  onOcrText: (event: ScreenOcrWatchTextEvent) => void;
}

export interface ScreenOcrWatchManager {
  getState: () => ScreenOcrWatchState;
  getLatestSnapshot: () => ScreenOcrLatestSnapshot | null;
  start: () => ScreenOcrWatchState;
  stop: () => ScreenOcrWatchState;
  toggle: () => ScreenOcrWatchState;
  scanNow: () => Promise<ScreenOcrWatchState>;
  addRegion: (label?: string) => ScreenOcrWatchState;
  replaceRegion: (label?: string) => ScreenOcrWatchState;
  replaceRegionAtBounds: (
    bounds: ScreenOverlayBounds,
    options?: { label?: string; autoStart?: boolean; scanImmediately?: boolean }
  ) => ScreenOcrWatchState;
  removeRegion: (id: string) => ScreenOcrWatchState;
  toggleRegionEnabled: (id: string, enabled: boolean) => ScreenOcrWatchState;
  setRegions: (nextRegions: readonly PinnedOcrRegion[]) => ScreenOcrWatchState;
  setFramesVisible: (visible: boolean) => ScreenOcrWatchState;
  updateConfig: (patch: Partial<ScreenOcrWatchConfig>) => ScreenOcrWatchState;
  dispose: () => void;
}

const DEFAULT_LOCAL_OCR_URL = "http://127.0.0.1:8000/ocr";
const LOCAL_OCR_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})(\/[A-Za-z0-9._~/-]*)?$/i;

/**
 * Strictly validates that a Local Neural OCR server URL (MangaOCR / RapidOCR / OwOCR)
 * points ONLY to `http://127.0.0.1:<port>[/path]` or `http://localhost:<port>[/path]`.
 */
export function validateLocalOcrLoopbackUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    throw new Error("URL ของ Local OCR Server ไม่ถูกต้อง");
  }
  const trimmed = rawUrl.trim();
  const match = LOCAL_OCR_URL_RE.exec(trimmed);
  if (!match || trimmed.includes("@") || trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("..")) {
    throw new Error("อนุญาตเฉพาะ URL ภายในเครื่อง http://127.0.0.1:<port>/ocr หรือ http://localhost:<port>/ocr เท่านั้น");
  }
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("หมายเลขพอร์ตของ Local OCR Server ไม่ถูกต้อง");
  }
  const pathname = match[3] || "/ocr";
  return `http://${match[1].toLowerCase()}:${port}${pathname}`;
}

const MAX_PINNED_REGIONS = 4;
const MIN_REGION_W = 40;
const MIN_REGION_H = 24;
const PERSIST_DEBOUNCE_MS = 300;
const BOUNDS_RESCAN_DEBOUNCE_MS = 240;

interface PersistedWatchData {
  regions: PinnedOcrRegion[];
  config: ScreenOcrWatchConfig;
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function computeDefaultPinnedRegionBounds(
  workArea: { x: number; y: number; width: number; height: number },
  index: number
): ScreenOverlayBounds {
  const width = Math.min(780, Math.max(300, Math.round(workArea.width * 0.55)));
  const height = index === 0 ? 150 : 90;
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const offsetY = index === 0 ? 0 : -(index * 110);
  const y = Math.max(
    workArea.y + 40,
    Math.round(workArea.y + workArea.height * 0.66 + offsetY)
  );
  return { x, y, width, height };
}

export function createScreenOcrWatchManager(
  deps: ScreenOcrWatchManagerDeps
): ScreenOcrWatchManager {
  const persistFile = path.join(deps.userDataDir, "screen-ocr-regions.json");
  const watchMachine = createOcrWatchStateMachine();
  const frameWindows = new Map<string, BrowserWindow>();

  let regions: PinnedOcrRegion[] = [];
  let config: ScreenOcrWatchConfig = {
    ocrMode: "windows",
    language: "Japanese",
    intervalMs: DEFAULT_WATCH_INTERVAL_MS,
    stabilityMs: DEFAULT_STABILITY_MS,
    enhanceContrast: false,
    localOcrUrl: DEFAULT_LOCAL_OCR_URL,
  };
  let running = false;
  let framesVisible = false;
  let status: ScreenOcrWatchStatus = "idle";
  let lastOcrMs: number | null = null;
  let lastEngine: "windows" | "gemini" | "local-ocr" | null = null;
  let lastTextPreview: string | null = null;
  let latestSnapshot: ScreenOcrLatestSnapshot | null = null;
  let lastEmittedText = "";
  let error: string | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let boundsScanTimer: ReturnType<typeof setTimeout> | null = null;
  let tickInFlight = false;
  let activeAbort: AbortController | null = null;
  let disposed = false;

  function loadPersisted(): void {
    try {
      if (!fs.existsSync(persistFile)) return;
      const raw = JSON.parse(fs.readFileSync(persistFile, "utf-8")) as Partial<PersistedWatchData>;
      if (raw.config && typeof raw.config === "object") {
        config = {
          ocrMode:
            raw.config.ocrMode === "windows" ||
            raw.config.ocrMode === "auto" ||
            raw.config.ocrMode === "gemini" ||
            raw.config.ocrMode === "local-ocr"
              ? raw.config.ocrMode
              : "windows",
          language: raw.config.language === "English" ? "English" : "Japanese",
          intervalMs: Math.round(
            clamp(raw.config.intervalMs ?? DEFAULT_WATCH_INTERVAL_MS, 150, 1500, DEFAULT_WATCH_INTERVAL_MS)
          ),
          stabilityMs: Math.round(
            clamp(raw.config.stabilityMs ?? DEFAULT_STABILITY_MS, 0, 800, DEFAULT_STABILITY_MS)
          ),
          enhanceContrast: Boolean(raw.config.enhanceContrast),
          localOcrUrl:
            typeof raw.config.localOcrUrl === "string" && raw.config.localOcrUrl.trim()
              ? raw.config.localOcrUrl.trim()
              : DEFAULT_LOCAL_OCR_URL,
        };
      }
      if (Array.isArray(raw.regions)) {
        const displays = screen.getAllDisplays();
        regions = raw.regions
          .filter(
            (r): r is PinnedOcrRegion =>
              Boolean(
                r &&
                  typeof r === "object" &&
                  typeof r.id === "string" &&
                  r.bounds &&
                  typeof r.bounds.width === "number" &&
                  typeof r.bounds.height === "number"
              )
          )
          .slice(0, MAX_PINNED_REGIONS)
          .map((r, idx) => {
            const bounds: ScreenOverlayBounds = {
              x: Math.round(r.bounds.x),
              y: Math.round(r.bounds.y),
              width: Math.max(MIN_REGION_W, Math.round(r.bounds.width)),
              height: Math.max(MIN_REGION_H, Math.round(r.bounds.height)),
            };
            const visibleBounds = isBoundsVisibleOnAnyDisplay(bounds, displays)
              ? bounds
              : computeDefaultPinnedRegionBounds(screen.getPrimaryDisplay().workArea, idx);
            return {
              id: r.id,
              label: typeof r.label === "string" && r.label.trim() ? r.label.trim() : `กรอบ OCR #${idx + 1}`,
              bounds: visibleBounds,
              enabled: r.enabled !== false,
            };
          });
      }
    } catch {
      /* ignore corrupt file */
    }
  }

  function schedulePersist(): void {
    if (disposed) return;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (disposed) return;
      try {
        const data: PersistedWatchData = { regions, config };
        fs.writeFileSync(persistFile, JSON.stringify(data, null, 2), "utf-8");
      } catch {
        /* ignore */
      }
    }, PERSIST_DEBOUNCE_MS);
  }

  function getState(): ScreenOcrWatchState {
    return {
      running,
      framesVisible,
      status,
      ocrMode: config.ocrMode,
      language: config.language,
      intervalMs: config.intervalMs,
      stabilityMs: config.stabilityMs,
      enhanceContrast: config.enhanceContrast,
      localOcrUrl: config.localOcrUrl,
      regions: regions.map((r) => ({ ...r, bounds: { ...r.bounds } })),
      lastOcrMs,
      lastEngine,
      lastTextPreview,
      hasLatestSnapshot: latestSnapshot !== null,
      error,
    };
  }

  function getLatestSnapshot(): ScreenOcrLatestSnapshot | null {
    return latestSnapshot ? { ...latestSnapshot } : null;
  }

  function emitState(): void {
    if (disposed) return;
    deps.onStateChanged(getState());
  }

  function destroyFrameWindow(id: string): void {
    const win = frameWindows.get(id);
    frameWindows.delete(id);
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
  }

  function syncFrameWindows(): void {
    if (disposed) return;
    const validIds = new Set(regions.filter((r) => r.enabled).map((r) => r.id));

    for (const id of Array.from(frameWindows.keys())) {
      if (!framesVisible || !validIds.has(id)) {
        destroyFrameWindow(id);
      }
    }

    if (!framesVisible) return;

    for (const reg of regions) {
      if (!reg.enabled) continue;
      const existing = frameWindows.get(reg.id);
      if (existing && !existing.isDestroyed()) {
        existing.showInactive();
        existing.setAlwaysOnTop(true, "screen-saver");
        continue;
      }

      const win = new BrowserWindow({
        x: reg.bounds.x,
        y: reg.bounds.y,
        width: reg.bounds.width,
        height: reg.bounds.height,
        minWidth: MIN_REGION_W,
        minHeight: MIN_REGION_H,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        alwaysOnTop: true,
        skipTaskbar: true,
        hasShadow: false,
        resizable: true,
        show: false,
        webPreferences: {
          preload: deps.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
        },
      });

      // Invisible to screen capture (WDA_EXCLUDEFROMCAPTURE) while staying 100% visible to the user!
      try {
        win.setContentProtection(true);
      } catch {
        /* ignore on unsupported platforms */
      }
      win.setAlwaysOnTop(true, "screen-saver");
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

      win.webContents.on("will-navigate", (event, url) => {
        if (!deps.isAppUrl(url)) event.preventDefault();
      });

      const handleBoundsUpdated = () => {
        if (win.isDestroyed()) return;
        const b = win.getBounds();
        const target = regions.find((r) => r.id === reg.id);
        if (!target) return;
        target.bounds = {
          x: Math.round(b.x),
          y: Math.round(b.y),
          width: Math.max(MIN_REGION_W, Math.round(b.width)),
          height: Math.max(MIN_REGION_H, Math.round(b.height)),
        };
        watchMachine.reset();
        lastEmittedText = "";
        schedulePersist();
        emitState();
        if (running) {
          if (boundsScanTimer) clearTimeout(boundsScanTimer);
          boundsScanTimer = setTimeout(() => {
            boundsScanTimer = null;
            if (running && !disposed) {
              void runTick(true);
            }
          }, BOUNDS_RESCAN_DEBOUNCE_MS);
        }
      };

      win.on("move", handleBoundsUpdated);
      win.on("resize", handleBoundsUpdated);
      win.on("closed", () => {
        if (frameWindows.get(reg.id) === win) {
          frameWindows.delete(reg.id);
        }
      });

      frameWindows.set(reg.id, win);

      const url = `${deps.nextUrl}/pin-region?id=${encodeURIComponent(reg.id)}&label=${encodeURIComponent(reg.label)}`;
      void win.loadURL(url).catch(() => {});
      win.once("ready-to-show", () => {
        if (!win.isDestroyed() && frameWindows.get(reg.id) === win && framesVisible) {
          win.showInactive();
          win.setAlwaysOnTop(true, "screen-saver");
        }
      });
    }
  }

  function clearPollTimer(): void {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function scheduleNextTick(): void {
    clearPollTimer();
    if (!running || disposed) return;
    const delay = watchMachine.getNextPollDelayMs(config.intervalMs, Date.now());
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void runTick(false);
    }, delay);
  }

  async function runTick(forced: boolean): Promise<void> {
    if (disposed) return;
    if (tickInFlight) {
      if (forced) {
        watchMachine.requestForceTrigger();
      }
      return;
    }

    const activeRegions = regions.filter((r) => r.enabled);
    if (activeRegions.length === 0) {
      status = "idle";
      running = false;
      emitState();
      return;
    }

    if (!deps.roiCapture.isSupported()) {
      status = "error";
      error = "โหมด Auto-OCR รองรับเฉพาะ Windows Desktop เท่านั้น";
      running = false;
      emitState();
      return;
    }

    tickInFlight = true;
    const controller = new AbortController();
    activeAbort = controller;

    try {
      // Convert DIP bounds to physical pixels per monitor cleanly
      const probeSpecs = activeRegions.map((reg) => {
        const phys = screen.dipToScreenRect(null, reg.bounds);
        // Inset by 3px in case content-protection fallback is active on older Windows builds
        const inset = framesVisible ? 3 : 0;
        return {
          id: reg.id,
          rect: {
            x: phys.x + inset,
            y: phys.y + inset,
            width: Math.max(16, phys.width - inset * 2),
            height: Math.max(16, phys.height - inset * 2),
          },
        };
      });

      const probeResults = await deps.roiCapture.probeRegions(probeSpecs, controller.signal);
      if (controller.signal.aborted || disposed) return;

      const composite = combineRegionSignatures(probeResults.map((p) => p.signature));
      if (!composite) return;

      if (forced) {
        watchMachine.requestForceTrigger();
      }

      const decision = watchMachine.observeFrame(composite, Date.now(), {
        stabilityMs: config.stabilityMs,
      });

      if (decision.action === "noop") {
        const nextStatus: ScreenOcrWatchStatus = running ? decision.phase : "idle";
        if (status !== nextStatus || error !== null) {
          status = nextStatus;
          error = null;
          emitState();
        }
        return;
      }

      // Run OCR on each non-blank region!
      status = "ocr";
      error = null;
      emitState();

      const ocrStartedAt = Date.now();
      const recognizedChunks: string[] = [];
      let resolvedEngine: "windows" | "gemini" | "local-ocr" =
        config.ocrMode === "gemini"
          ? "gemini"
          : config.ocrMode === "local-ocr"
            ? "local-ocr"
            : "windows";

      for (const probe of probeResults) {
        if (controller.signal.aborted || disposed) return;
        if (probe.signature.isBlank) continue;

        const exported = await deps.roiCapture.exportLastPng(
          probe.regionId,
          2400,
          controller.signal,
          { enhanceContrast: config.enhanceContrast }
        );
        if (controller.signal.aborted || disposed) return;

        // Retain the latest game capture snapshot (<= 2MB) in RAM for 1-click Anki Picture export
        if (exported.buffer.length <= 2 * 1024 * 1024) {
          latestSnapshot = {
            base64: exported.buffer.toString("base64"),
            width: exported.width,
            height: exported.height,
            capturedAt: Date.now(),
          };
        }

        const res = await deps.recognizePng(
          exported.buffer,
          exported.width,
          exported.height,
          config,
          controller.signal
        );
        if (controller.signal.aborted || disposed) return;

        resolvedEngine = res.engine;
        const clean = res.text.trim();
        if (clean) recognizedChunks.push(clean);
      }

      watchMachine.markOcrCommitted(composite, Date.now());
      const ocrMs = Math.max(1, Date.now() - ocrStartedAt);
      const combinedText = recognizedChunks.join("\n").trim();

      lastOcrMs = ocrMs;
      lastEngine = resolvedEngine;
      status = running ? "watching" : "idle";

      if (combinedText && (forced || combinedText !== lastEmittedText)) {
        lastEmittedText = combinedText;
        lastTextPreview = combinedText.slice(0, 120);
        deps.onOcrText({
          text: combinedText,
          engine: resolvedEngine,
          ocrMs,
          regionCount: activeRegions.length,
          forced,
        });
      }
      emitState();
    } catch (err) {
      if (controller.signal.aborted || disposed) return;
      const msg = err instanceof Error ? err.message : "Auto-OCR เกิดข้อผิดพลาด";
      error = msg;
      status = running ? "error" : "idle";
      emitState();
    } finally {
      if (activeAbort === controller) {
        activeAbort = null;
      }
      tickInFlight = false;
      if (running && !disposed) {
        scheduleNextTick();
      }
    }
  }

  function start(): ScreenOcrWatchState {
    if (disposed) return getState();
    if (regions.length === 0) {
      addRegion();
    }
    if (!regions.some((r) => r.enabled)) {
      regions[0].enabled = true;
    }
    running = true;
    error = null;
    status = "watching";
    watchMachine.reset();
    lastEmittedText = "";
    emitState();
    void runTick(false);
    return getState();
  }

  function stop(): ScreenOcrWatchState {
    running = false;
    clearPollTimer();
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
    status = "idle";
    watchMachine.reset();
    emitState();
    return getState();
  }

  function toggle(): ScreenOcrWatchState {
    return running ? stop() : start();
  }

  async function scanNow(): Promise<ScreenOcrWatchState> {
    if (disposed) return getState();
    if (regions.length === 0) {
      addRegion();
    }
    await runTick(true);
    return getState();
  }

  function addRegion(label?: string): ScreenOcrWatchState {
    if (disposed || regions.length >= MAX_PINNED_REGIONS) return getState();
    const idx = regions.length;
    const primary = screen.getPrimaryDisplay();
    const newRegion: PinnedOcrRegion = {
      id: `reg_${crypto.randomUUID().slice(0, 8)}`,
      label:
        label && label.trim()
          ? label.trim()
          : idx === 0
            ? "กล่องบทสนทนา"
            : idx === 1
              ? "ชื่อตัวละคร"
              : `กรอบ OCR #${idx + 1}`,
      bounds: computeDefaultPinnedRegionBounds(primary.workArea, idx),
      enabled: true,
    };
    regions.push(newRegion);
    framesVisible = true;
    watchMachine.reset();
    schedulePersist();
    syncFrameWindows();
    emitState();
    return getState();
  }

  function replaceRegion(label?: string): ScreenOcrWatchState {
    const primary = screen.getPrimaryDisplay();
    return replaceRegionAtBounds(computeDefaultPinnedRegionBounds(primary.workArea, 0), {
      label,
      autoStart: false,
      scanImmediately: false,
    });
  }

  function replaceRegionAtBounds(
    rawBounds: ScreenOverlayBounds,
    options?: { label?: string; autoStart?: boolean; scanImmediately?: boolean }
  ): ScreenOcrWatchState {
    if (disposed) return getState();
    for (const id of Array.from(frameWindows.keys())) {
      destroyFrameWindow(id);
    }
    const cleanBounds: ScreenOverlayBounds = {
      x: Math.round(rawBounds.x),
      y: Math.round(rawBounds.y),
      width: Math.max(MIN_REGION_W, Math.round(rawBounds.width)),
      height: Math.max(MIN_REGION_H, Math.round(rawBounds.height)),
    };
    regions = [
      {
        id: `reg_${crypto.randomUUID().slice(0, 8)}`,
        label: options?.label && options.label.trim() ? options.label.trim() : "กล่องบทสนทนา",
        bounds: cleanBounds,
        enabled: true,
      },
    ];
    framesVisible = true;
    lastEmittedText = "";
    error = null;
    watchMachine.reset();
    schedulePersist();
    syncFrameWindows();

    if (options?.autoStart) {
      running = true;
      status = "watching";
      emitState();
      if (options.scanImmediately !== false) {
        void runTick(true).finally(() => {
          if (running && !disposed) scheduleNextTick();
        });
      } else {
        scheduleNextTick();
      }
      return getState();
    }

    emitState();
    if (options?.scanImmediately) {
      void runTick(true);
    }
    return getState();
  }

  function removeRegion(id: string): ScreenOcrWatchState {
    const before = regions.length;
    regions = regions.filter((r) => r.id !== id);
    if (regions.length === before) return getState();
    destroyFrameWindow(id);
    if (regions.length === 0 && running) {
      stop();
    } else {
      watchMachine.reset();
      schedulePersist();
      emitState();
    }
    return getState();
  }

  function toggleRegionEnabled(id: string, enabled: boolean): ScreenOcrWatchState {
    const target = regions.find((r) => r.id === id);
    if (!target) return getState();
    target.enabled = Boolean(enabled);
    watchMachine.reset();
    schedulePersist();
    syncFrameWindows();
    emitState();
    return getState();
  }

  function setRegions(nextRegions: readonly PinnedOcrRegion[]): ScreenOcrWatchState {
    if (disposed || !Array.isArray(nextRegions)) return getState();
    const displays = screen.getAllDisplays();
    const primaryWorkArea = screen.getPrimaryDisplay().workArea;

    // Destroy all current frame windows so changed coordinates / labels refresh cleanly
    for (const id of Array.from(frameWindows.keys())) {
      destroyFrameWindow(id);
    }

    regions = nextRegions
      .filter(
        (r): r is PinnedOcrRegion =>
          Boolean(
            r &&
              typeof r === "object" &&
              typeof r.id === "string" &&
              r.bounds &&
              typeof r.bounds.width === "number" &&
              typeof r.bounds.height === "number"
          )
      )
      .slice(0, MAX_PINNED_REGIONS)
      .map((r, idx) => {
        const bounds: ScreenOverlayBounds = {
          x: Math.round(r.bounds.x),
          y: Math.round(r.bounds.y),
          width: Math.max(MIN_REGION_W, Math.round(r.bounds.width)),
          height: Math.max(MIN_REGION_H, Math.round(r.bounds.height)),
        };
        const visibleBounds = isBoundsVisibleOnAnyDisplay(bounds, displays)
          ? bounds
          : computeDefaultPinnedRegionBounds(primaryWorkArea, idx);
        return {
          id: r.id,
          label:
            typeof r.label === "string" && r.label.trim()
              ? r.label.trim()
              : `กรอบ OCR #${idx + 1}`,
          bounds: visibleBounds,
          enabled: r.enabled !== false,
        };
      });

    watchMachine.reset();
    lastEmittedText = "";
    schedulePersist();
    syncFrameWindows();
    emitState();
    return getState();
  }

  function setFramesVisible(visible: boolean): ScreenOcrWatchState {
    framesVisible = Boolean(visible);
    syncFrameWindows();
    emitState();
    return getState();
  }

  function updateConfig(patch: Partial<ScreenOcrWatchConfig>): ScreenOcrWatchState {
    if (!patch || typeof patch !== "object") return getState();
    if (
      patch.ocrMode === "windows" ||
      patch.ocrMode === "auto" ||
      patch.ocrMode === "gemini" ||
      patch.ocrMode === "local-ocr"
    ) {
      config.ocrMode = patch.ocrMode;
    }
    if (patch.language === "Japanese" || patch.language === "English") {
      config.language = patch.language;
    }
    if (typeof patch.intervalMs === "number") {
      config.intervalMs = Math.round(clamp(patch.intervalMs, 150, 1500, config.intervalMs));
    }
    if (typeof patch.stabilityMs === "number") {
      config.stabilityMs = Math.round(clamp(patch.stabilityMs, 0, 800, config.stabilityMs));
    }
    if (typeof patch.enhanceContrast === "boolean") {
      config.enhanceContrast = patch.enhanceContrast;
    }
    if (typeof patch.localOcrUrl === "string" && patch.localOcrUrl.trim()) {
      config.localOcrUrl = patch.localOcrUrl.trim();
    }
    schedulePersist();
    emitState();
    return getState();
  }

  function dispose(): void {
    disposed = true;
    running = false;
    clearPollTimer();
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (boundsScanTimer) {
      clearTimeout(boundsScanTimer);
      boundsScanTimer = null;
    }
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
    for (const id of Array.from(frameWindows.keys())) {
      destroyFrameWindow(id);
    }
  }

  loadPersisted();

  return {
    getState,
    getLatestSnapshot,
    start,
    stop,
    toggle,
    scanNow,
    addRegion,
    replaceRegion,
    replaceRegionAtBounds,
    removeRegion,
    toggleRegionEnabled,
    setRegions,
    setFramesVisible,
    updateConfig,
    dispose,
  };
}
