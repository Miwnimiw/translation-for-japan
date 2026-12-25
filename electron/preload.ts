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

  /** Check if running inside Electron */
  isElectron: true as const,
});
