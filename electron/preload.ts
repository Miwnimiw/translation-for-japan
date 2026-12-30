import { contextBridge, ipcRenderer } from "electron";

type CloudKeyProviderId = "openai" | "openrouter" | "groq" | "deepseek" | "anthropic" | "custom";
type CloudKeySource = "saved" | "environment" | "env-file" | "none";
type CloudKeyStatusMap = Record<CloudKeyProviderId, { configured: boolean; source: CloudKeySource }>;

interface DesktopShortcutStatusMap {
  captureScreen: { shortcut: string; registered: boolean };
  toggleWindow: { shortcut: string; registered: boolean };
}

interface DesktopStatus {
  version: string;
  mode: "development" | "preview" | "production" | "portable";
  isPackaged: boolean;
  isDev: boolean;
  isPreview: boolean;
  isPortable: boolean;
  userDataPath: string;
  migrationStatus: string;
  shortcut: string;
  shortcutRegistered: boolean;
  shortcutStatuses?: DesktopShortcutStatusMap;
  apiKeyConfigured: boolean;
  apiKeySource: "saved" | "environment" | "env-file" | "none";
  apiKeyEncrypted: boolean | null;
  cloudKeyStatuses?: CloudKeyStatusMap;
}

type KeyResult = { ok: boolean; error?: string; status?: DesktopStatus };
type GlobalKeybindUpdateResult = {
  ok: boolean;
  registered: boolean;
  status?: DesktopStatus;
  error?: string;
};
type OcrEngineSetting = "auto" | "windows" | "gemini";
type PreferredLanguageSetting = "Japanese" | "English";

interface DesktopSettings {
  shortcut: string;
  toggleWindowShortcut?: string;
  startWithWindows: boolean;
  minimizeToTray: boolean;
  ocrEngine: OcrEngineSetting;
  defaultLanguage: PreferredLanguageSetting;
}

interface OcrJobSnapshot {
  id: string;
  status: "running" | "done" | "error" | "cancelled";
  engine: "windows" | "gemini";
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  result?: string;
  error?: string;
  hasRetainedCrop?: boolean;
  fallbackReason?: string;
}

interface WindowsOcrLanguageStatus {
  supported: boolean;
  checked: boolean;
  availableLanguages: string[];
  hasJapanese: boolean;
  hasEnglish: boolean;
  hasThai: boolean;
  tags: {
    ja: string | null;
    en: string | null;
    th: string | null;
  };
  error?: string;
}

interface SystemHardwareInfo {
  totalRamGb: number;
  cpuCores: number;
  platform: string;
}

interface ScreenOverlayState {
  open: boolean;
  clickThrough: boolean;
  clipboardWatch: boolean;
}

interface PinnedOcrRegion {
  id: string;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  enabled: boolean;
}

interface ScreenOcrWatchConfig {
  ocrMode: "windows" | "auto" | "gemini" | "local-ocr";
  language: "Japanese" | "English";
  intervalMs: number;
  stabilityMs: number;
  enhanceContrast: boolean;
  localOcrUrl: string;
}

interface ScreenOcrLatestSnapshot {
  base64: string;
  width: number;
  height: number;
  capturedAt: number;
}

interface ScreenOcrWatchState extends ScreenOcrWatchConfig {
  running: boolean;
  framesVisible: boolean;
  status: "idle" | "watching" | "settling" | "ocr" | "error";
  regions: PinnedOcrRegion[];
  lastOcrMs: number | null;
  lastEngine: "windows" | "gemini" | "local-ocr" | null;
  lastTextPreview: string | null;
  hasLatestSnapshot: boolean;
  error: string | null;
}

interface ScreenOcrWatchTextEvent {
  text: string;
  engine: "windows" | "gemini" | "local-ocr";
  ocrMs: number;
  regionCount: number;
  forced: boolean;
}

interface ActiveGameWindowInfo {
  processName: string;
  displayName: string;
  windowTitle: string;
  detectedAt: number;
}

interface HookThreadInfo {
  id: string;
  name: string;
  lastText: string;
  messageCount: number;
  lastSeenAt: number;
}

interface HookBridgeConfig {
  serverPort: number;
  clientUrl: string;
  debounceMs: number;
  selectedThreadIds: string[];
}

interface HookBridgeState extends HookBridgeConfig {
  serverRunning: boolean;
  serverClientsCount: number;
  clientStatus: "disconnected" | "connecting" | "connected" | "error";
  threads: HookThreadInfo[];
  lastError: string | null;
}

interface HookBridgeTextEvent {
  threadId: string;
  threadName: string;
  text: string;
  processName?: string;
  source: "ws-server" | "http-hook" | "ws-client";
}

// ─── Expose safe API to renderer (Next.js pages) ──────────────────────────────
// The Gemini API key is write-only from the renderer's point of view: it can be
// saved or cleared, but is never returned to the page.
contextBridge.exposeInMainWorld("electronAPI", {
  /** Copy text to system clipboard */
  copyToClipboard: (text: string): Promise<boolean> =>
    ipcRenderer.invoke("copy-to-clipboard", text),

  /** Load desktop settings */
  getSettings: (): Promise<DesktopSettings | null> =>
    ipcRenderer.invoke("get-settings"),

  /** Save desktop settings */
  saveSettings: (settings: Partial<DesktopSettings>): Promise<boolean> =>
    ipcRenderer.invoke("save-settings", settings),

  /** Pause/resume OS global shortcuts while recording a new custom keybind */
  setShortcutRecording: (paused: boolean): Promise<boolean> =>
    ipcRenderer.invoke("set-shortcut-recording", paused),

  /** Native Windows app-command bridge for Mouse4/Mouse5 while recording a keybind */
  onMouseButtonRecorded: (cb: (button: "Mouse3" | "Mouse4" | "Mouse5") => void) => {
    const handler = (_: Electron.IpcRendererEvent, button: "Mouse3" | "Mouse4" | "Mouse5") =>
      cb(button);
    ipcRenderer.on("mouse-button-recorded", handler);
    return () => ipcRenderer.removeListener("mouse-button-recorded", handler);
  },

  /** Update and register a global desktop keybind immediately */
  updateGlobalKeybind: (
    actionId: "captureScreen" | "toggleWindow",
    accelerator: string
  ): Promise<GlobalKeybindUpdateResult> =>
    ipcRenderer.invoke("update-global-keybind", actionId, accelerator),

  /** Open URL in default browser */
  openExternal: (url: string): Promise<void> =>
    ipcRenderer.invoke("open-external", url),

  /** Trigger native screen capture overlay */
  triggerCapture: (): Promise<void> =>
    ipcRenderer.invoke("trigger-capture"),

  /** Get current platform */
  getPlatform: (): Promise<string> =>
    ipcRenderer.invoke("get-platform"),

  /** Get application version from Electron main process (app.getVersion()) */
  getAppVersion: (): Promise<string> =>
    ipcRenderer.invoke("get-app-version"),

  /** Get the current main-owned OCR job snapshot (never includes image bytes). */
  getCurrentOcrJob: (): Promise<OcrJobSnapshot | null> =>
    ipcRenderer.invoke("get-current-ocr-job"),

  /** Cancel the currently running main-owned OCR job. */
  cancelOcrJob: (): Promise<OcrJobSnapshot | null> =>
    ipcRenderer.invoke("cancel-ocr-job"),

  /** Release retained crop bytes in main process memory. */
  clearRetainedOcrCrop: (): Promise<void> =>
    ipcRenderer.invoke("clear-retained-ocr-crop"),

  /** Re-run Gemini AI Vision on the latest retained crop in main process. */
  rereadOcrJob: (): Promise<OcrJobSnapshot | null> =>
    ipcRenderer.invoke("reread-ocr-job"),

  /** Run Desktop OCR pipeline (Windows OCR / Auto / Gemini + disk cache) on uploaded image bytes. */
  runOcrOnImageBuffer: (
    bytes: Uint8Array,
    mimeType: string
  ): Promise<{ ok: boolean; job?: OcrJobSnapshot; fallbackToHttp?: boolean; error?: string }> =>
    ipcRenderer.invoke("run-ocr-on-image-buffer", bytes, mimeType),

  /** Clear only the app's own persistent OCR image-text cache file (no arguments/paths). */
  clearOcrCache: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke("clear-ocr-cache"),

  /** Inspect Windows WinRT OCR availability & installed language packs. */
  getWindowsOcrStatus: (): Promise<WindowsOcrLanguageStatus | null> =>
    ipcRenderer.invoke("get-windows-ocr-status"),

  /** Listen for OCR job status/result updates pushed from main. Returns a cleanup function. */
  onOcrJobUpdated: (callback: (snapshot: OcrJobSnapshot) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: OcrJobSnapshot) =>
      callback(snapshot);
    ipcRenderer.on("ocr-job-updated", handler);
    return () => ipcRenderer.removeListener("ocr-job-updated", handler);
  },

  /** Report allowlisted OCR render perf milestones to main telemetry. */
  notifyOcrPerf: (markName: "renderer_attached" | "result_shown"): void => {
    ipcRenderer.send("ocr-perf-event", markName);
  },

  /** Listen for native screen-capture failures. Returns a cleanup function. */
  onCaptureError: (callback: (message: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on("ocr-capture-error", handler);
    return () => ipcRenderer.removeListener("ocr-capture-error", handler);
  },

  /**
   * Ask the main process to navigate the renderer to a route.
   * The renderer layout listens for the reply via onNavigateTo.
   */
  navigateTo: (routePath: string): Promise<void> =>
    ipcRenderer.invoke("navigate-to", routePath),

  /**
   * Listen for navigation requests pushed from the main process.
   * Returns a cleanup function.
   */
  onNavigateTo: (callback: (routePath: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, routePath: string) =>
      callback(routePath);
    ipcRenderer.on("navigate-to", handler);
    return () => ipcRenderer.removeListener("navigate-to", handler);
  },

  /** Desktop runtime info (version, data folder, shortcut + API key status). */
  getDesktopStatus: (): Promise<DesktopStatus | null> =>
    ipcRenderer.invoke("get-desktop-status"),

  /** Read-only coarse host hardware metrics (RAM GB, CPU core count, platform). */
  getSystemHardwareInfo: (): Promise<SystemHardwareInfo | null> =>
    ipcRenderer.invoke("get-system-hardware-info"),

  /** Save the Gemini API key (encrypted in the user data folder). */
  setGeminiApiKey: (key: string): Promise<KeyResult> =>
    ipcRenderer.invoke("set-gemini-api-key", key),

  /** Remove the saved Gemini API key. */
  clearGeminiApiKey: (): Promise<KeyResult> =>
    ipcRenderer.invoke("clear-gemini-api-key"),

  /** Save a non-Gemini Cloud AI API key (DPAPI encrypted, write-only from renderer). */
  setCloudApiKey: (provider: CloudKeyProviderId, key: string): Promise<KeyResult> =>
    ipcRenderer.invoke("set-cloud-api-key", provider, key),

  /** Remove a saved non-Gemini Cloud AI API key. */
  clearCloudApiKey: (provider: CloudKeyProviderId): Promise<KeyResult> =>
    ipcRenderer.invoke("clear-cloud-api-key", provider),

  /** Open the user data folder in Explorer. */
  openUserDataFolder: (): Promise<void> =>
    ipcRenderer.invoke("open-user-data-folder"),

  // ── ScreenTranslator Floating Overlay & Clipboard Monitor ─────────────────
  openScreenOverlay: (): Promise<ScreenOverlayState | null> =>
    ipcRenderer.invoke("screen-overlay-open"),

  closeScreenOverlay: (): Promise<ScreenOverlayState | null> =>
    ipcRenderer.invoke("screen-overlay-close"),

  toggleScreenOverlay: (): Promise<ScreenOverlayState | null> =>
    ipcRenderer.invoke("screen-overlay-toggle"),

  getScreenOverlayState: (): Promise<ScreenOverlayState | null> =>
    ipcRenderer.invoke("screen-overlay-get-state"),

  setScreenOverlayClickThrough: (locked: boolean): Promise<ScreenOverlayState | null> =>
    ipcRenderer.invoke("screen-overlay-set-click-through", locked),

  setScreenOverlayClipboardWatch: (enabled: boolean): Promise<ScreenOverlayState | null> =>
    ipcRenderer.invoke("screen-overlay-set-clipboard-watch", enabled),

  resetScreenOverlayBounds: (): Promise<ScreenOverlayState | null> =>
    ipcRenderer.invoke("screen-overlay-reset-bounds"),

  focusScreenTranslatorDashboard: (): Promise<void> =>
    ipcRenderer.invoke("focus-screen-translator"),

  onScreenOverlayStateChanged: (
    callback: (state: ScreenOverlayState) => void
  ): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: ScreenOverlayState) =>
      callback(state);
    ipcRenderer.on("screen-overlay-state-changed", handler);
    return () => ipcRenderer.removeListener("screen-overlay-state-changed", handler);
  },

  onScreenOverlayClipboardText: (callback: (text: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, text: string) => callback(text);
    ipcRenderer.on("screen-overlay-clipboard-text", handler);
    return () => ipcRenderer.removeListener("screen-overlay-clipboard-text", handler);
  },

  // ── ScreenTranslator Phase 2: Pinned OCR Auto-Watch ───────────────────────
  getScreenOcrWatchState: (): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-get-state"),

  startScreenOcrWatch: (): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-start"),

  stopScreenOcrWatch: (): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-stop"),

  toggleScreenOcrWatch: (): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-toggle"),

  scanScreenOcrNow: (): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-scan-now"),

  addScreenOcrRegion: (label?: string): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-add-region", label),

  replaceScreenOcrRegion: (label?: string): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-replace-region", label),

  selectScreenOcrRegion: (): Promise<boolean> =>
    ipcRenderer.invoke("screen-ocr-watch-select-region"),

  removeScreenOcrRegion: (id: string): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-remove-region", id),

  toggleScreenOcrRegion: (id: string, enabled: boolean): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-toggle-region", id, enabled),

  setScreenOcrFramesVisible: (visible: boolean): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-set-frames-visible", visible),

  updateScreenOcrWatchConfig: (
    patch: Partial<ScreenOcrWatchConfig>
  ): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-update-config", patch),

  setScreenOcrRegions: (
    regions: PinnedOcrRegion[]
  ): Promise<ScreenOcrWatchState | null> =>
    ipcRenderer.invoke("screen-ocr-watch-set-regions", regions),

  getLatestScreenOcrSnapshot: (): Promise<ScreenOcrLatestSnapshot | null> =>
    ipcRenderer.invoke("screen-ocr-watch-get-latest-snapshot"),

  // ── ScreenTranslator Phase 3: Active Game Window (.exe) Tracker ───────────
  setActiveGameWindowTracking: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke("screen-active-window-set-enabled", enabled),

  getLastActiveGameWindow: (): Promise<ActiveGameWindowInfo | null> =>
    ipcRenderer.invoke("screen-active-window-get-last"),

  onActiveGameWindowChanged: (
    callback: (info: ActiveGameWindowInfo) => void
  ): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, info: ActiveGameWindowInfo) =>
      callback(info);
    ipcRenderer.on("screen-active-window-changed", handler);
    return () => ipcRenderer.removeListener("screen-active-window-changed", handler);
  },

  // ── ScreenTranslator Phase 5: Game Text Hook Bridge ───────────────────────
  getScreenHookState: (): Promise<HookBridgeState | null> =>
    ipcRenderer.invoke("screen-hook-get-state"),

  startScreenHookServer: (port?: number): Promise<HookBridgeState | null> =>
    ipcRenderer.invoke("screen-hook-start-server", port),

  stopScreenHookServer: (): Promise<HookBridgeState | null> =>
    ipcRenderer.invoke("screen-hook-stop-server"),

  connectScreenHookClient: (wsUrl?: string): Promise<HookBridgeState | null> =>
    ipcRenderer.invoke("screen-hook-connect-client", wsUrl),

  disconnectScreenHookClient: (): Promise<HookBridgeState | null> =>
    ipcRenderer.invoke("screen-hook-disconnect-client"),

  selectScreenHookThreads: (threadIds: string[]): Promise<HookBridgeState | null> =>
    ipcRenderer.invoke("screen-hook-select-threads", threadIds),

  clearScreenHookThreads: (): Promise<HookBridgeState | null> =>
    ipcRenderer.invoke("screen-hook-clear-threads"),

  updateScreenHookConfig: (patch: Partial<HookBridgeConfig>): Promise<HookBridgeState | null> =>
    ipcRenderer.invoke("screen-hook-update-config", patch),

  injectScreenHookTestText: (text: string): Promise<HookBridgeState | null> =>
    ipcRenderer.invoke("screen-hook-inject-test", text),

  onScreenHookStateChanged: (callback: (state: HookBridgeState) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: HookBridgeState) => callback(state);
    ipcRenderer.on("screen-hook-state-changed", handler);
    return () => ipcRenderer.removeListener("screen-hook-state-changed", handler);
  },

  onScreenHookText: (callback: (event: HookBridgeTextEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: HookBridgeTextEvent) =>
      callback(payload);
    ipcRenderer.on("screen-hook-text", handler);
    return () => ipcRenderer.removeListener("screen-hook-text", handler);
  },

  onScreenOcrWatchStateChanged: (
    callback: (state: ScreenOcrWatchState) => void
  ): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: ScreenOcrWatchState) =>
      callback(state);
    ipcRenderer.on("screen-ocr-watch-state-changed", handler);
    return () => ipcRenderer.removeListener("screen-ocr-watch-state-changed", handler);
  },

  onScreenOcrWatchText: (
    callback: (event: ScreenOcrWatchTextEvent) => void
  ): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: ScreenOcrWatchTextEvent) =>
      callback(payload);
    ipcRenderer.on("screen-ocr-watch-text", handler);
    return () => ipcRenderer.removeListener("screen-ocr-watch-text", handler);
  },

  /** Check if running inside Electron */
  isElectron: true as const,
});
