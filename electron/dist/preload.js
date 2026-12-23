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
    /** Get the current main-owned OCR job snapshot (never includes image bytes). */
    getCurrentOcrJob: () => electron_1.ipcRenderer.invoke("get-current-ocr-job"),
    /** Cancel the currently running main-owned OCR job. */
    cancelOcrJob: () => electron_1.ipcRenderer.invoke("cancel-ocr-job"),
    /** Release retained crop bytes in main process memory. */
    clearRetainedOcrCrop: () => electron_1.ipcRenderer.invoke("clear-retained-ocr-crop"),
    /** Re-run Gemini AI Vision on the latest retained crop in main process. */
    rereadOcrJob: () => electron_1.ipcRenderer.invoke("reread-ocr-job"),
    /** Run Desktop OCR pipeline (Windows OCR / Auto / Gemini + disk cache) on uploaded image bytes. */
    runOcrOnImageBuffer: (bytes, mimeType) => electron_1.ipcRenderer.invoke("run-ocr-on-image-buffer", bytes, mimeType),
    /** Clear only the app's own persistent OCR image-text cache file (no arguments/paths). */
    clearOcrCache: () => electron_1.ipcRenderer.invoke("clear-ocr-cache"),
    /** Inspect Windows WinRT OCR availability & installed language packs. */
    getWindowsOcrStatus: () => electron_1.ipcRenderer.invoke("get-windows-ocr-status"),
    /** Listen for OCR job status/result updates pushed from main. Returns a cleanup function. */
    onOcrJobUpdated: (callback) => {
        const handler = (_event, snapshot) => callback(snapshot);
        electron_1.ipcRenderer.on("ocr-job-updated", handler);
        return () => electron_1.ipcRenderer.removeListener("ocr-job-updated", handler);
    },
    /** Report allowlisted OCR render perf milestones to main telemetry. */
    notifyOcrPerf: (markName) => {
        electron_1.ipcRenderer.send("ocr-perf-event", markName);
    },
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
    /** Read-only coarse host hardware metrics (RAM GB, CPU core count, platform). */
    getSystemHardwareInfo: () => electron_1.ipcRenderer.invoke("get-system-hardware-info"),
    /** Save the Gemini API key (encrypted in the user data folder). */
    setGeminiApiKey: (key) => electron_1.ipcRenderer.invoke("set-gemini-api-key", key),
    /** Remove the saved Gemini API key. */
    clearGeminiApiKey: () => electron_1.ipcRenderer.invoke("clear-gemini-api-key"),
    /** Save a non-Gemini Cloud AI API key (DPAPI encrypted, write-only from renderer). */
    setCloudApiKey: (provider, key) => electron_1.ipcRenderer.invoke("set-cloud-api-key", provider, key),
    /** Remove a saved non-Gemini Cloud AI API key. */
    clearCloudApiKey: (provider) => electron_1.ipcRenderer.invoke("clear-cloud-api-key", provider),
    /** Open the user data folder in Explorer. */
    openUserDataFolder: () => electron_1.ipcRenderer.invoke("open-user-data-folder"),
    /** Check if running inside Electron */
    isElectron: true,
});
//# sourceMappingURL=preload.js.map