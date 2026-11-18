"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
// ─── Expose safe API to renderer (Next.js pages) ──────────────────────────────
// The Gemini API key is write-only from the renderer's point of view: it can be
// saved or cleared, but is never returned to the page.
electron_1.contextBridge.exposeInMainWorld("electronAPI", {
    /** Copy text to system clipboard */
    copyToClipboard: (text) => electron_1.ipcRenderer.invoke("copy-to-clipboard", text),
    /** Load desktop settings */
    getSettings: () => electron_1.ipcRenderer.invoke("get-settings"),
    /** Save desktop settings */
    saveSettings: (settings) => electron_1.ipcRenderer.invoke("save-settings", settings),
    /** Open URL in default browser */
    openExternal: (url) => electron_1.ipcRenderer.invoke("open-external", url),
    /** Trigger native screen capture overlay */
    triggerCapture: () => electron_1.ipcRenderer.invoke("trigger-capture"),
    /** Get current platform */
    getPlatform: () => electron_1.ipcRenderer.invoke("get-platform"),
    /** Get application version from Electron main process (app.getVersion()) */
    getAppVersion: () => electron_1.ipcRenderer.invoke("get-app-version"),
    /**
     * Listen for "a captured image is waiting" notifications from the overlay.
     * Call consumePendingOcrImage() to receive the image. Returns a cleanup function.
     */
    onOcrImageReady: (callback) => {
        const handler = () => callback();
        electron_1.ipcRenderer.on("ocr-image-ready", handler);
        return () => electron_1.ipcRenderer.removeListener("ocr-image-ready", handler);
    },
    /** Take the pending captured image (PNG data URL) once, or null if none. */
    consumePendingOcrImage: () => electron_1.ipcRenderer.invoke("consume-pending-ocr-image"),
    /** Listen for native screen-capture failures. Returns a cleanup function. */
    onCaptureError: (callback) => {
        const handler = (_event, message) => callback(message);
        electron_1.ipcRenderer.on("ocr-capture-error", handler);
        return () => electron_1.ipcRenderer.removeListener("ocr-capture-error", handler);
    },
    /**
     * Ask the main process to navigate the renderer to a route.
     * The renderer layout listens for the reply via onNavigateTo.
     */
    navigateTo: (routePath) => electron_1.ipcRenderer.invoke("navigate-to", routePath),
    /**
     * Listen for navigation requests pushed from the main process.
     * Returns a cleanup function.
     */
    onNavigateTo: (callback) => {
        const handler = (_event, routePath) => callback(routePath);
        electron_1.ipcRenderer.on("navigate-to", handler);
        return () => electron_1.ipcRenderer.removeListener("navigate-to", handler);
    },
    /** Desktop runtime info (version, data folder, shortcut + API key status). */
    getDesktopStatus: () => electron_1.ipcRenderer.invoke("get-desktop-status"),
    /** Save the Gemini API key (encrypted in the user data folder). */
    setGeminiApiKey: (key) => electron_1.ipcRenderer.invoke("set-gemini-api-key", key),
    /** Remove the saved Gemini API key. */
    clearGeminiApiKey: () => electron_1.ipcRenderer.invoke("clear-gemini-api-key"),
    /** Open the user data folder in Explorer. */
    openUserDataFolder: () => electron_1.ipcRenderer.invoke("open-user-data-folder"),
    /** Check if running inside Electron */
    isElectron: true,
});
//# sourceMappingURL=preload.js.map