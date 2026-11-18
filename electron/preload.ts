import { contextBridge, ipcRenderer } from "electron";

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
  apiKeyConfigured: boolean;
  apiKeySource: "saved" | "environment" | "env-file" | "none";
  apiKeyEncrypted: boolean | null;
}

type KeyResult = { ok: boolean; error?: string; status?: DesktopStatus };

// ─── Expose safe API to renderer (Next.js pages) ──────────────────────────────
// The Gemini API key is write-only from the renderer's point of view: it can be
// saved or cleared, but is never returned to the page.
contextBridge.exposeInMainWorld("electronAPI", {
  /** Copy text to system clipboard */
  copyToClipboard: (text: string): Promise<boolean> =>
    ipcRenderer.invoke("copy-to-clipboard", text),

  /** Load desktop settings */
  getSettings: (): Promise<{
    shortcut: string;
    startWithWindows: boolean;
    minimizeToTray: boolean;
  }> => ipcRenderer.invoke("get-settings"),

  /** Save desktop settings */
  saveSettings: (settings: {
    shortcut?: string;
    startWithWindows?: boolean;
    minimizeToTray?: boolean;
  }): Promise<boolean> => ipcRenderer.invoke("save-settings", settings),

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

  /**
   * Listen for "a captured image is waiting" notifications from the overlay.
   * Call consumePendingOcrImage() to receive the image. Returns a cleanup function.
   */
  onOcrImageReady: (callback: () => void): (() => void) => {
    const handler = () => callback();
    ipcRenderer.on("ocr-image-ready", handler);
    return () => ipcRenderer.removeListener("ocr-image-ready", handler);
  },

  /** Take the pending captured image (PNG data URL) once, or null if none. */
  consumePendingOcrImage: (): Promise<string | null> =>
    ipcRenderer.invoke("consume-pending-ocr-image"),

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

  /** Save the Gemini API key (encrypted in the user data folder). */
  setGeminiApiKey: (key: string): Promise<KeyResult> =>
    ipcRenderer.invoke("set-gemini-api-key", key),

  /** Remove the saved Gemini API key. */
  clearGeminiApiKey: (): Promise<KeyResult> =>
    ipcRenderer.invoke("clear-gemini-api-key"),

  /** Open the user data folder in Explorer. */
  openUserDataFolder: (): Promise<void> =>
    ipcRenderer.invoke("open-user-data-folder"),

  /** Check if running inside Electron */
  isElectron: true as const,
});
