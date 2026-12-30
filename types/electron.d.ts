// Type declarations for Electron API exposed via contextBridge (preload.ts)
// This file is auto-loaded by TypeScript when placed in the types/ directory.

declare global {
  type DesktopCloudProviderId =
    | "openai"
    | "openrouter"
    | "groq"
    | "deepseek"
    | "anthropic"
    | "custom";

  type DesktopKeySource = "saved" | "environment" | "env-file" | "none";

  type DesktopCloudKeyStatusMap = Record<
    DesktopCloudProviderId,
    { configured: boolean; source: DesktopKeySource }
  >;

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
    apiKeySource: DesktopKeySource;
    apiKeyEncrypted: boolean | null;
    cloudKeyStatuses?: DesktopCloudKeyStatusMap;
  }

  interface DesktopKeyResult {
    ok: boolean;
    error?: string;
    status?: DesktopStatus;
  }

  interface DesktopGlobalKeybindResult {
    ok: boolean;
    registered: boolean;
    status?: DesktopStatus;
    error?: string;
  }

  type DesktopOcrEngine = "auto" | "windows" | "gemini";

  interface DesktopSettings {
    shortcut: string;
    toggleWindowShortcut?: string;
    startWithWindows: boolean;
    minimizeToTray: boolean;
    ocrEngine: DesktopOcrEngine;
    defaultLanguage: "Japanese" | "English";
  }

  interface DesktopOcrJobSnapshot {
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
    fromCache?: boolean;
    cacheMatchType?: "exact" | "perceptual";
  }

  interface DesktopWindowsOcrStatus {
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

  interface DesktopSystemHardwareInfo {
    totalRamGb: number;
    cpuCores: number;
    platform: string;
  }

  interface DesktopScreenOverlayState {
    open: boolean;
    clickThrough: boolean;
    clipboardWatch: boolean;
  }

  interface DesktopPinnedOcrRegion {
    id: string;
    label: string;
    bounds: { x: number; y: number; width: number; height: number };
    enabled: boolean;
  }

  interface DesktopScreenOcrWatchConfig {
    ocrMode: "windows" | "auto" | "gemini" | "local-ocr";
    language: "Japanese" | "English";
    intervalMs: number;
    stabilityMs: number;
    enhanceContrast: boolean;
    localOcrUrl: string;
  }

  interface DesktopScreenOcrLatestSnapshot {
    base64: string;
    width: number;
    height: number;
    capturedAt: number;
  }

  interface DesktopScreenOcrWatchState extends DesktopScreenOcrWatchConfig {
    running: boolean;
    framesVisible: boolean;
    status: "idle" | "watching" | "settling" | "ocr" | "error";
    regions: DesktopPinnedOcrRegion[];
    lastOcrMs: number | null;
    lastEngine: "windows" | "gemini" | "local-ocr" | null;
    lastTextPreview: string | null;
    hasLatestSnapshot: boolean;
    error: string | null;
  }

  interface DesktopScreenOcrWatchTextEvent {
    text: string;
    engine: "windows" | "gemini" | "local-ocr";
    ocrMs: number;
    regionCount: number;
    forced: boolean;
  }

  interface DesktopActiveGameWindowInfo {
    processName: string;
    displayName: string;
    windowTitle: string;
    detectedAt: number;
  }

  interface DesktopHookThreadInfo {
    id: string;
    name: string;
    lastText: string;
    messageCount: number;
    lastSeenAt: number;
  }

  interface DesktopHookBridgeConfig {
    serverPort: number;
    clientUrl: string;
    debounceMs: number;
    selectedThreadIds: string[];
  }

  interface DesktopHookBridgeState extends DesktopHookBridgeConfig {
    serverRunning: boolean;
    serverClientsCount: number;
    clientStatus: "disconnected" | "connecting" | "connected" | "error";
    threads: DesktopHookThreadInfo[];
    lastError: string | null;
  }

  interface DesktopHookBridgeTextEvent {
    threadId: string;
    threadName: string;
    text: string;
    processName?: string;
    source: "ws-server" | "http-hook" | "ws-client";
  }

  interface ElectronAPI {
    /** Copy text to system clipboard */
    copyToClipboard: (text: string) => Promise<boolean>;

    /** Load desktop settings */
    getSettings: () => Promise<DesktopSettings | null>;

    /** Save desktop settings */
    saveSettings: (settings: Partial<DesktopSettings>) => Promise<boolean>;

    /** Pause/resume OS global shortcuts while recording a new custom keybind */
    setShortcutRecording?: (paused: boolean) => Promise<boolean>;

    /** Native Windows app-command bridge for Mouse4/Mouse5 while recording a keybind */
    onMouseButtonRecorded?: (
      cb: (button: "Mouse3" | "Mouse4" | "Mouse5") => void
    ) => () => void;

    /** Update and register a global desktop keybind immediately */
    updateGlobalKeybind?: (
      actionId: "captureScreen" | "toggleWindow",
      accelerator: string
    ) => Promise<DesktopGlobalKeybindResult>;

    /** Open URL in default browser */
    openExternal: (url: string) => Promise<void>;

    /** Trigger native screen capture overlay */
    triggerCapture: () => Promise<void>;

    /** Get current platform ("win32" | "darwin" | "linux") */
    getPlatform: () => Promise<string>;

    /** Get application version from Electron main process (app.getVersion()) */
    getAppVersion: () => Promise<string>;

    /** Get the current main-owned OCR job snapshot (never includes image bytes). */
    getCurrentOcrJob: () => Promise<DesktopOcrJobSnapshot | null>;

    /** Cancel the currently running main-owned OCR job. */
    cancelOcrJob: () => Promise<DesktopOcrJobSnapshot | null>;

    /** Release retained crop bytes in main process memory. */
    clearRetainedOcrCrop: () => Promise<void>;

    /** Re-run Gemini AI Vision on the latest retained crop in main process. */
    rereadOcrJob: () => Promise<DesktopOcrJobSnapshot | null>;

    /** Run Desktop OCR pipeline (Windows OCR / Auto / Gemini + disk cache) on uploaded image bytes. */
    runOcrOnImageBuffer?: (
      bytes: Uint8Array,
      mimeType: string
    ) => Promise<{
      ok: boolean;
      job?: DesktopOcrJobSnapshot;
      fallbackToHttp?: boolean;
      error?: string;
    }>;

    /** Clear only the app's own persistent OCR image-text cache file (no arguments/paths). */
    clearOcrCache?: () => Promise<{ ok: boolean; error?: string }>;

    /** Inspect Windows WinRT OCR availability & installed language packs. */
    getWindowsOcrStatus: () => Promise<DesktopWindowsOcrStatus | null>;

    /** Listen for OCR job status/result updates pushed from main. Returns a cleanup function. */
    onOcrJobUpdated: (callback: (snapshot: DesktopOcrJobSnapshot) => void) => () => void;

    /** Report allowlisted OCR render perf milestones to main telemetry. */
    notifyOcrPerf: (markName: "renderer_attached" | "result_shown") => void;

    /** Notified when native screen capture fails. Returns a cleanup function. */
    onCaptureError: (callback: (message: string) => void) => () => void;

    /**
     * Ask the main process to navigate renderer to a Next.js route path.
     * The route will be broadcast back via onNavigateTo.
     */
    navigateTo: (routePath: string) => Promise<void>;

    /**
     * Listen for navigate-to events pushed from main process.
     * Returns a cleanup function.
     */
    onNavigateTo: (callback: (routePath: string) => void) => () => void;

    /** Desktop runtime info (never includes the API key itself). */
    getDesktopStatus: () => Promise<DesktopStatus | null>;

    /** Read-only coarse host hardware metrics (RAM GB, CPU core count, platform). */
    getSystemHardwareInfo?: () => Promise<DesktopSystemHardwareInfo | null>;

    /** Save the Gemini API key (encrypted, main process only). */
    setGeminiApiKey: (key: string) => Promise<DesktopKeyResult>;

    /** Remove the saved Gemini API key. */
    clearGeminiApiKey: () => Promise<DesktopKeyResult>;

    /** Save a non-Gemini Cloud AI API key (DPAPI encrypted, write-only from renderer). */
    setCloudApiKey?: (
      provider: DesktopCloudProviderId,
      key: string
    ) => Promise<DesktopKeyResult>;

    /** Remove a saved non-Gemini Cloud AI API key. */
    clearCloudApiKey?: (provider: DesktopCloudProviderId) => Promise<DesktopKeyResult>;

    /** Open the user data folder in Explorer. */
    openUserDataFolder: () => Promise<void>;

    // ── ScreenTranslator Floating Overlay & Clipboard Monitor ───────────────
    openScreenOverlay?: () => Promise<DesktopScreenOverlayState | null>;
    closeScreenOverlay?: () => Promise<DesktopScreenOverlayState | null>;
    toggleScreenOverlay?: () => Promise<DesktopScreenOverlayState | null>;
    getScreenOverlayState?: () => Promise<DesktopScreenOverlayState | null>;
    setScreenOverlayClickThrough?: (
      locked: boolean
    ) => Promise<DesktopScreenOverlayState | null>;
    setScreenOverlayClipboardWatch?: (
      enabled: boolean
    ) => Promise<DesktopScreenOverlayState | null>;
    resetScreenOverlayBounds?: () => Promise<DesktopScreenOverlayState | null>;
    focusScreenTranslatorDashboard?: () => Promise<void>;
    onScreenOverlayStateChanged?: (
      callback: (state: DesktopScreenOverlayState) => void
    ) => () => void;
    onScreenOverlayClipboardText?: (callback: (text: string) => void) => () => void;

    // ── ScreenTranslator Phase 2: Pinned OCR Auto-Watch ───────────────────────
    getScreenOcrWatchState?: () => Promise<DesktopScreenOcrWatchState | null>;
    startScreenOcrWatch?: () => Promise<DesktopScreenOcrWatchState | null>;
    stopScreenOcrWatch?: () => Promise<DesktopScreenOcrWatchState | null>;
    toggleScreenOcrWatch?: () => Promise<DesktopScreenOcrWatchState | null>;
    scanScreenOcrNow?: () => Promise<DesktopScreenOcrWatchState | null>;
    addScreenOcrRegion?: (label?: string) => Promise<DesktopScreenOcrWatchState | null>;
    replaceScreenOcrRegion?: (label?: string) => Promise<DesktopScreenOcrWatchState | null>;
    selectScreenOcrRegion?: () => Promise<boolean>;
    removeScreenOcrRegion?: (id: string) => Promise<DesktopScreenOcrWatchState | null>;
    toggleScreenOcrRegion?: (
      id: string,
      enabled: boolean
    ) => Promise<DesktopScreenOcrWatchState | null>;
    setScreenOcrFramesVisible?: (visible: boolean) => Promise<DesktopScreenOcrWatchState | null>;
    updateScreenOcrWatchConfig?: (
      patch: Partial<DesktopScreenOcrWatchConfig>
    ) => Promise<DesktopScreenOcrWatchState | null>;
    setScreenOcrRegions?: (
      regions: DesktopPinnedOcrRegion[]
    ) => Promise<DesktopScreenOcrWatchState | null>;
    getLatestScreenOcrSnapshot?: () => Promise<DesktopScreenOcrLatestSnapshot | null>;
    setActiveGameWindowTracking?: (enabled: boolean) => Promise<boolean>;
    getLastActiveGameWindow?: () => Promise<DesktopActiveGameWindowInfo | null>;
    onActiveGameWindowChanged?: (
      callback: (info: DesktopActiveGameWindowInfo) => void
    ) => () => void;

    // ── ScreenTranslator Phase 5: Game Text Hook Bridge ─────────────────────
    getScreenHookState?: () => Promise<DesktopHookBridgeState | null>;
    startScreenHookServer?: (port?: number) => Promise<DesktopHookBridgeState | null>;
    stopScreenHookServer?: () => Promise<DesktopHookBridgeState | null>;
    connectScreenHookClient?: (wsUrl?: string) => Promise<DesktopHookBridgeState | null>;
    disconnectScreenHookClient?: () => Promise<DesktopHookBridgeState | null>;
    selectScreenHookThreads?: (threadIds: string[]) => Promise<DesktopHookBridgeState | null>;
    clearScreenHookThreads?: () => Promise<DesktopHookBridgeState | null>;
    updateScreenHookConfig?: (
      patch: Partial<DesktopHookBridgeConfig>
    ) => Promise<DesktopHookBridgeState | null>;
    injectScreenHookTestText?: (text: string) => Promise<DesktopHookBridgeState | null>;
    onScreenHookStateChanged?: (callback: (state: DesktopHookBridgeState) => void) => () => void;
    onScreenHookText?: (callback: (event: DesktopHookBridgeTextEvent) => void) => () => void;
    onScreenOcrWatchStateChanged?: (
      callback: (state: DesktopScreenOcrWatchState) => void
    ) => () => void;
    onScreenOcrWatchText?: (
      callback: (event: DesktopScreenOcrWatchTextEvent) => void
    ) => () => void;

    /** True when running inside Electron */
    isElectron: true;
  }

  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export {};
