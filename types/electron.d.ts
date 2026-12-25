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

  interface ElectronAPI {
    /** Copy text to system clipboard */
    copyToClipboard: (text: string) => Promise<boolean>;

    /** Load desktop settings */
    getSettings: () => Promise<DesktopSettings | null>;

    /** Save desktop settings */
    saveSettings: (settings: Partial<DesktopSettings>) => Promise<boolean>;

    /** Pause/resume OS global shortcuts while recording a new custom keybind */
    setShortcutRecording?: (paused: boolean) => Promise<boolean>;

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

    /** True when running inside Electron */
    isElectron: true;
  }

  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export {};
