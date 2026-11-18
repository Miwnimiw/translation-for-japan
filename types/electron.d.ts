// Type declarations for Electron API exposed via contextBridge (preload.ts)
// This file is auto-loaded by TypeScript when placed in the types/ directory.

declare global {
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

  interface DesktopKeyResult {
    ok: boolean;
    error?: string;
    status?: DesktopStatus;
  }

  interface ElectronAPI {
    /** Copy text to system clipboard */
    copyToClipboard: (text: string) => Promise<boolean>;

    /** Load desktop settings */
    getSettings: () => Promise<{
      shortcut: string;
      startWithWindows: boolean;
      minimizeToTray: boolean;
    }>;

    /** Save desktop settings */
    saveSettings: (settings: {
      shortcut?: string;
      startWithWindows?: boolean;
      minimizeToTray?: boolean;
    }) => Promise<boolean>;

    /** Open URL in default browser */
    openExternal: (url: string) => Promise<void>;

    /** Trigger native screen capture overlay */
    triggerCapture: () => Promise<void>;

    /** Get current platform ("win32" | "darwin" | "linux") */
    getPlatform: () => Promise<string>;

    /** Get application version from Electron main process (app.getVersion()) */
    getAppVersion: () => Promise<string>;

    /**
     * Notified when the native overlay has captured an image.
     * Call consumePendingOcrImage() to receive it. Returns a cleanup function.
     */
    onOcrImageReady: (callback: () => void) => () => void;

    /** Take the pending captured image (PNG data URL) once, or null. */
    consumePendingOcrImage: () => Promise<string | null>;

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

    /** Save the Gemini API key (encrypted, main process only). */
    setGeminiApiKey: (key: string) => Promise<DesktopKeyResult>;

    /** Remove the saved Gemini API key. */
    clearGeminiApiKey: () => Promise<DesktopKeyResult>;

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
