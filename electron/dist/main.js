"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const path = __importStar(require("path"));
const http = __importStar(require("http"));
const net = __importStar(require("net"));
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const user_data_1 = require("./user-data");
// ─── Environment & Isolated User Data Profile ────────────────────────────────
// Modes:
//  - development: `npm run electron:dev`       → %APPDATA%\Kotoba-Dev
//  - preview:     `npm run electron:preview`   → %APPDATA%\Kotoba-Preview
//  - production:  installed Kotoba-Setup.exe   → %APPDATA%\Kotoba
//  - portable:    Kotoba-Portable.exe          → <PORTABLE_EXECUTABLE_DIR>\Kotoba-Data
//  - smoke-test:  --smoke-test                 → isolated os.tmpdir() folder
const IS_SMOKE_TEST = process.argv.includes("--smoke-test") || process.env.KOTOBA_SMOKE_TEST === "1";
const PROJECT_ROOT = path.join(__dirname, "..", ".."); // electron/dist → project root
// NOTE: the origin (host + port) MUST stay "http://localhost:3399".
// Saved Text / Flashcards / Vocabulary / Settings live in the renderer's
// localStorage, which Chromium keys by origin. Changing host or port would make
// existing user data invisible.
const NEXT_PORT = Number(process.env.KOTOBA_PORT) || 3399;
const NEXT_URL = `http://localhost:${NEXT_PORT}`;
const SERVER_HOST = "127.0.0.1"; // bind loopback only — never expose the API (and key) to the LAN
const ICON_PNG = path.join(__dirname, "..", "icons", "icon.png");
const OVERLAY_HTML = path.join(__dirname, "..", "overlay.html");
let USER_DATA_CONFIG;
try {
    USER_DATA_CONFIG = (0, user_data_1.resolveUserDataConfig)({
        isPackaged: electron_1.app.isPackaged,
        appDataDir: electron_1.app.getPath("appData"),
        nodeEnv: process.env.NODE_ENV,
        portableExecutableDir: process.env.PORTABLE_EXECUTABLE_DIR,
        portableExecutableFile: process.env.PORTABLE_EXECUTABLE_FILE,
        explicitUserDataDir: process.env.KOTOBA_USER_DATA_DIR,
        smokeProfileDir: process.env.KOTOBA_SMOKE_PROFILE_DIR,
        isSmokeTest: IS_SMOKE_TEST,
    });
    if (!(0, user_data_1.isWritableDirectory)(USER_DATA_CONFIG.userDataDir)) {
        throw new Error(`User data directory is not writable: ${USER_DATA_CONFIG.userDataDir}`);
    }
}
catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Kotoba] Fatal user data profile error:", msg);
    if (!IS_SMOKE_TEST) {
        electron_1.dialog.showErrorBox("Kotoba – Profile Error", msg);
    }
    electron_1.app.exit(1);
    throw err;
}
const APP_MODE = USER_DATA_CONFIG.mode;
const IS_DEV = USER_DATA_CONFIG.isDev;
const IS_PREVIEW = USER_DATA_CONFIG.isPreview;
const IS_PORTABLE = USER_DATA_CONFIG.isPortable;
const USER_DATA = USER_DATA_CONFIG.userDataDir;
const MIGRATION_RESULT = (0, user_data_1.runSafeMigration)(USER_DATA_CONFIG);
if (MIGRATION_RESULT.status === "migrated") {
    console.log(`[Kotoba] Migrated verified legacy production data from ${MIGRATION_RESULT.sourceDir}`);
}
else if (MIGRATION_RESULT.status === "stopped-ambiguous-source") {
    console.warn(`[Kotoba] ${MIGRATION_RESULT.reason}`);
}
fs.mkdirSync(USER_DATA, { recursive: true });
electron_1.app.setPath("userData", USER_DATA);
electron_1.app.setPath("sessionData", USER_DATA);
if (!USER_DATA_CONFIG.isTemporarySmokeProfile) {
    (0, user_data_1.writeProfileMetadata)(USER_DATA, APP_MODE, electron_1.app.getVersion());
}
const SETTINGS_FILE = path.join(USER_DATA, "settings.json");
const API_KEY_FILE = path.join(USER_DATA, "gemini-key.bin");
const LOG_DIR = path.join(USER_DATA, "logs");
// ─── Single instance ──────────────────────────────────────────────────────────
const gotLock = electron_1.app.requestSingleInstanceLock();
if (!gotLock) {
    electron_1.app.quit();
}
// ─── State ────────────────────────────────────────────────────────────────────
let mainWindow = null;
let overlayWindow = null;
let tray = null;
let serverProc = null;
let serverStopping = false;
let isQuitting = false;
let shortcutRegistered = false;
let captureInProgress = false;
let hiddenForCapture = false;
let pendingOcrImage = null;
const DEFAULT_SETTINGS = {
    shortcut: "CommandOrControl+Shift+E",
    startWithWindows: false,
    minimizeToTray: true,
};
function loadSettings() {
    try {
        if (fs.existsSync(SETTINGS_FILE)) {
            const raw = fs.readFileSync(SETTINGS_FILE, "utf-8");
            const merged = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
            // Old builds defaulted to Ctrl+Shift+T; the Text Extractor shortcut is Ctrl+Shift+E.
            if (merged.shortcut === "CommandOrControl+Shift+T")
                merged.shortcut = DEFAULT_SETTINGS.shortcut;
            return merged;
        }
    }
    catch {
        // fall through to defaults
    }
    return { ...DEFAULT_SETTINGS };
}
function saveSettings(settings) {
    const updated = { ...loadSettings(), ...settings };
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(updated, null, 2), "utf-8");
}
function readSavedApiKey() {
    try {
        if (!fs.existsSync(API_KEY_FILE))
            return null;
        if (!electron_1.safeStorage.isEncryptionAvailable()) {
            console.error("[Kotoba] safeStorage encryption is unavailable; cannot read saved API key.");
            return null;
        }
        const buf = fs.readFileSync(API_KEY_FILE);
        // Never accept unencrypted/base64 fallback payloads; require DPAPI encryption.
        if (buf.subarray(0, 4).toString("utf-8") === "b64:") {
            console.warn("[Kotoba] Refusing to load unencrypted legacy API key file.");
            return null;
        }
        return electron_1.safeStorage.decryptString(buf);
    }
    catch (err) {
        console.error("[Kotoba] Could not decrypt saved API key:", err instanceof Error ? err.message : "decrypt_error");
        return null;
    }
}
function writeSavedApiKey(key) {
    if (!electron_1.safeStorage.isEncryptionAvailable()) {
        throw new Error("ระบบเข้ารหัสของ Windows (safeStorage) ไม่พร้อมใช้งาน ไม่สามารถบันทึก API Key แบบไม่เข้ารหัสได้");
    }
    fs.writeFileSync(API_KEY_FILE, electron_1.safeStorage.encryptString(key));
    return { encrypted: true };
}
function readEnvFileKey() {
    // Local development convenience only: never used by packaged builds or preview mode.
    if (electron_1.app.isPackaged || !IS_DEV)
        return null;
    const envLocal = path.join(PROJECT_ROOT, ".env.local");
    if (!fs.existsSync(envLocal))
        return null;
    const match = fs
        .readFileSync(envLocal, "utf-8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith("GEMINI_API_KEY="));
    const value = match?.slice("GEMINI_API_KEY=".length).trim();
    return value || null;
}
function resolveApiKey() {
    const saved = readSavedApiKey();
    if (saved)
        return { key: saved, source: "saved" };
    if (process.env.GEMINI_API_KEY)
        return { key: process.env.GEMINI_API_KEY, source: "environment" };
    const fromFile = readEnvFileKey();
    if (fromFile)
        return { key: fromFile, source: "env-file" };
    return { key: null, source: "none" };
}
// ─── Logging ──────────────────────────────────────────────────────────────────
const serverLogTail = [];
function logServer(chunk) {
    for (const line of chunk.split(/\r?\n/)) {
        if (!line.trim())
            continue;
        serverLogTail.push(line);
        if (serverLogTail.length > 80)
            serverLogTail.shift();
    }
    try {
        fs.mkdirSync(LOG_DIR, { recursive: true });
        fs.appendFileSync(path.join(LOG_DIR, "next-server.log"), chunk);
    }
    catch {
        /* ignore */
    }
}
// ─── Next.js production server (bundled standalone build) ────────────────────
function getServerEntry() {
    return electron_1.app.isPackaged
        ? path.join(process.resourcesPath, "app-server", "server.js")
        : path.join(PROJECT_ROOT, ".next", "standalone", "server.js");
}
function isPortFree(port) {
    return new Promise((resolve) => {
        const tester = net
            .createServer()
            .once("error", () => resolve(false))
            .once("listening", () => tester.close(() => resolve(true)))
            .listen(port, SERVER_HOST);
    });
}
function probe(url) {
    return new Promise((resolve) => {
        const req = http.get(url, { timeout: 2000 }, (res) => {
            res.resume();
            resolve(!!res.statusCode && res.statusCode < 500);
        });
        req.on("error", () => resolve(false));
        req.on("timeout", () => {
            req.destroy();
            resolve(false);
        });
    });
}
async function waitForUrl(url, timeoutMs, isAlive = () => true) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        if (!isAlive())
            throw new Error("Server process exited during startup");
        if (await probe(url))
            return;
        await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(`Server did not respond within ${Math.round(timeoutMs / 1000)}s (${url})`);
}
class PortInUseError extends Error {
}
async function startNextServer() {
    if (IS_DEV) {
        // `npm run electron:dev` already runs `next dev -p 3399`
        await waitForUrl(NEXT_URL, 120000);
        return;
    }
    const entry = getServerEntry();
    if (!fs.existsSync(entry)) {
        throw new Error(`Bundled Next.js server not found:\n${entry}\n\n` +
            (electron_1.app.isPackaged
                ? "The installation appears to be incomplete. Please reinstall Kotoba."
                : 'Run "npm run build" first (it creates .next/standalone).'));
    }
    if (!(await isPortFree(NEXT_PORT))) {
        throw new PortInUseError(`Port ${NEXT_PORT} is already in use by another program.\n` +
            `พอร์ต ${NEXT_PORT} ถูกโปรแกรมอื่นใช้งานอยู่ กรุณาปิดโปรแกรมนั้นแล้วลองใหม่`);
    }
    const { key } = resolveApiKey();
    const env = {};
    for (const [k, v] of Object.entries(process.env))
        if (typeof v === "string")
            env[k] = v;
    Object.assign(env, {
        PORT: String(NEXT_PORT),
        HOSTNAME: SERVER_HOST,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
    });
    delete env.ELECTRON_RUN_AS_NODE;
    if (key)
        env.GEMINI_API_KEY = key;
    else
        delete env.GEMINI_API_KEY;
    logServer(`\n=== ${new Date().toISOString()} starting ${entry} ===\n`);
    serverStopping = false;
    const proc = electron_1.utilityProcess.fork(entry, [], {
        cwd: path.dirname(entry),
        env,
        stdio: "pipe",
        serviceName: "Kotoba Next.js Server",
    });
    serverProc = proc;
    let alive = true;
    proc.stdout?.on("data", (d) => logServer(d.toString()));
    proc.stderr?.on("data", (d) => logServer(d.toString()));
    proc.on("exit", (code) => {
        alive = false;
        logServer(`=== server exited with code ${code} ===\n`);
        if (serverProc === proc)
            serverProc = null;
        if (!serverStopping && !isQuitting) {
            console.error(`[Kotoba] Next.js server exited unexpectedly (code ${code})`);
        }
    });
    await waitForUrl(`http://${SERVER_HOST}:${NEXT_PORT}/`, 60000, () => alive);
}
function stopNextServer() {
    const proc = serverProc;
    if (!proc)
        return Promise.resolve();
    serverStopping = true;
    return new Promise((resolve) => {
        const done = () => resolve();
        proc.once("exit", done);
        proc.kill();
        setTimeout(done, 3000);
    });
}
async function restartNextServer() {
    if (IS_DEV)
        return;
    await stopNextServer();
    await startNextServer();
}
// ─── Main Window ──────────────────────────────────────────────────────────────
const LOADING_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Kotoba</title>
<style>html,body{height:100%;margin:0;background:#0f172a;color:#cbd5e1;font-family:"Segoe UI",sans-serif;
display:flex;align-items:center;justify-content:center}.w{text-align:center}.k{font-size:56px;color:#fff}
.s{margin-top:12px;font-size:13px;opacity:.7}</style></head><body><div class="w"><div class="k">言葉</div>
<div class="s">Kotoba กำลังเริ่มต้น…</div></div></body></html>`;
function isAppUrl(url) {
    return url === NEXT_URL || url.startsWith(NEXT_URL + "/");
}
function createMainWindow() {
    const win = new electron_1.BrowserWindow({
        width: 1280,
        height: 820,
        minWidth: 900,
        minHeight: 600,
        title: "Kotoba – JP/EN Translator",
        icon: fs.existsSync(ICON_PNG) ? ICON_PNG : undefined,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            preload: path.join(__dirname, "preload.js"),
        },
        show: false,
        backgroundColor: "#0f172a",
    });
    mainWindow = win;
    win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(LOADING_HTML));
    win.once("ready-to-show", () => {
        win.show();
    });
    // Keep the window on the app; open external links in the default browser.
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//.test(url) && !isAppUrl(url))
            electron_1.shell.openExternal(url);
        return { action: "deny" };
    });
    win.webContents.on("will-navigate", (e, url) => {
        if (!isAppUrl(url)) {
            e.preventDefault();
            if (/^https?:\/\//.test(url))
                electron_1.shell.openExternal(url);
        }
    });
    win.on("close", (e) => {
        if (!isQuitting && loadSettings().minimizeToTray) {
            e.preventDefault();
            win.hide();
        }
    });
    win.on("closed", () => {
        if (mainWindow === win)
            mainWindow = null;
    });
    return win;
}
function showMainWindow() {
    if (!mainWindow) {
        const win = createMainWindow();
        win.loadURL(NEXT_URL);
        return;
    }
    if (mainWindow.isMinimized())
        mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
}
async function bootApp() {
    for (;;) {
        try {
            await startNextServer();
            await mainWindow?.loadURL(NEXT_URL);
            return;
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            console.error("[Kotoba] Startup failed:", message);
            if (process.argv.includes("--smoke-test") || process.env.KOTOBA_SMOKE_TEST === "1") {
                console.error("[Kotoba SmokeTest StartupFailure]", serverLogTail.slice(-15).join("\n"));
                await stopNextServer();
                cleanupSmokeProfile();
                electron_1.app.exit(1);
                return;
            }
            const detail = err instanceof PortInUseError
                ? "Kotoba ต้องใช้พอร์ตนี้เพื่อให้ข้อมูลที่บันทึกไว้ยังคงอยู่ (Saved Text / Flashcards)."
                : serverLogTail.slice(-15).join("\n") || undefined;
            const { response } = await electron_1.dialog.showMessageBox({
                type: "error",
                title: "Kotoba",
                message: "ไม่สามารถเริ่มต้น Kotoba ได้ (Kotoba could not start)",
                detail: `${message}${detail ? "\n\n" + detail : ""}\n\nLog: ${path.join(LOG_DIR, "next-server.log")}`,
                buttons: ["ลองใหม่ (Retry)", "ออก (Quit)"],
                defaultId: 0,
                cancelId: 1,
            });
            if (response !== 0) {
                quitApp();
                return;
            }
            await stopNextServer();
        }
    }
}
// ─── System Tray ──────────────────────────────────────────────────────────────
function createTray() {
    const icon = fs.existsSync(ICON_PNG)
        ? electron_1.nativeImage.createFromPath(ICON_PNG).resize({ width: 16, height: 16 })
        : electron_1.nativeImage.createEmpty();
    tray = new electron_1.Tray(icon);
    tray.setToolTip("Kotoba Translator");
    const contextMenu = electron_1.Menu.buildFromTemplate([
        { label: "เปิดโปรแกรม", click: () => showMainWindow() },
        {
            label: "จับข้อความจากหน้าจอ (Ctrl+Shift+E)",
            click: () => triggerScreenCapture(),
        },
        { type: "separator" },
        { label: "ออกจากโปรแกรม", click: () => quitApp() },
    ]);
    tray.setContextMenu(contextMenu);
    tray.on("double-click", () => showMainWindow());
}
// ─── Global Shortcut ──────────────────────────────────────────────────────────
let registeredShortcut = null;
function registerShortcut() {
    const shortcut = loadSettings().shortcut || DEFAULT_SETTINGS.shortcut;
    if (registeredShortcut)
        electron_1.globalShortcut.unregister(registeredShortcut);
    registeredShortcut = null;
    try {
        shortcutRegistered = electron_1.globalShortcut.register(shortcut, () => {
            triggerScreenCapture();
        });
    }
    catch (err) {
        console.error("[Kotoba] Invalid shortcut:", shortcut, err);
        shortcutRegistered = false;
    }
    if (shortcutRegistered) {
        registeredShortcut = shortcut;
    }
    else {
        console.warn(`[Kotoba] Could not register shortcut: ${shortcut} (in use by another app?)`);
        tray?.setToolTip(`Kotoba Translator — shortcut ${shortcut} unavailable`);
    }
}
// ─── Screen Capture Overlay ───────────────────────────────────────────────────
function restoreAfterCapture() {
    captureInProgress = false;
    if (hiddenForCapture && mainWindow && !mainWindow.isVisible())
        mainWindow.showInactive();
    hiddenForCapture = false;
}
function notifyCaptureError(message) {
    if (mainWindow && isAppUrl(mainWindow.webContents.getURL())) {
        mainWindow.webContents.send("ocr-capture-error", message);
    }
    else {
        electron_1.dialog.showErrorBox("Kotoba – Screen Capture", message);
    }
}
async function triggerScreenCapture() {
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
        const display = electron_1.screen.getDisplayNearestPoint(electron_1.screen.getCursorScreenPoint());
        const scale = display.scaleFactor || 1;
        const sources = await electron_1.desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: {
                width: Math.round(display.size.width * scale),
                height: Math.round(display.size.height * scale),
            },
        });
        if (!sources.length)
            throw new Error("ไม่พบหน้าจอสำหรับจับภาพ (no screen sources available)");
        const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
        if (source.thumbnail.isEmpty()) {
            throw new Error("Windows ไม่อนุญาตให้จับภาพหน้าจอ (empty screenshot)");
        }
        const imageDataURL = source.thumbnail.toDataURL();
        if (overlayWindow) {
            overlayWindow.destroy();
            overlayWindow = null;
        }
        const { x, y, width, height } = display.bounds;
        overlayWindow = new electron_1.BrowserWindow({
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
    }
    catch (err) {
        console.error("[Kotoba] Screen capture error:", err);
        overlayWindow?.destroy();
        overlayWindow = null;
        restoreAfterCapture();
        notifyCaptureError(err instanceof Error ? err.message : String(err));
    }
}
/** Route a captured image to the Text Extractor page (/ocr), wherever the user is. */
function deliverPendingOcrImage() {
    if (!mainWindow) {
        const win = createMainWindow();
        win.loadURL(`${NEXT_URL}/ocr`);
        return;
    }
    showMainWindow();
    const current = mainWindow.webContents.getURL();
    if (!isAppUrl(current))
        return; // still booting; /ocr will pick it up when opened
    if (new URL(current).pathname === "/ocr") {
        mainWindow.webContents.send("ocr-image-ready");
    }
    else {
        mainWindow.webContents.send("navigate-to", "/ocr");
    }
}
// ─── IPC Handlers ─────────────────────────────────────────────────────────────
function fromApp(event) {
    const url = event.senderFrame?.url ?? "";
    return isAppUrl(url);
}
function fromOverlay(event) {
    return !!overlayWindow && event.sender === overlayWindow.webContents;
}
function getDesktopStatus() {
    const { source } = resolveApiKey();
    return {
        version: electron_1.app.getVersion(),
        mode: APP_MODE,
        isPackaged: electron_1.app.isPackaged,
        isDev: IS_DEV,
        isPreview: IS_PREVIEW,
        isPortable: IS_PORTABLE,
        userDataPath: USER_DATA,
        migrationStatus: MIGRATION_RESULT.status,
        shortcut: registeredShortcut ?? loadSettings().shortcut,
        shortcutRegistered,
        apiKeyConfigured: source !== "none",
        apiKeySource: source,
        apiKeyEncrypted: source === "saved" ? electron_1.safeStorage.isEncryptionAvailable() : null,
    };
}
function setupIPC() {
    // Overlay → Main: region selected
    electron_1.ipcMain.on("region-selected", (event, croppedDataURL) => {
        if (!fromOverlay(event))
            return;
        if (typeof croppedDataURL !== "string" || !croppedDataURL.startsWith("data:image/"))
            return;
        overlayWindow?.destroy();
        overlayWindow = null;
        captureInProgress = false;
        hiddenForCapture = false;
        pendingOcrImage = croppedDataURL;
        deliverPendingOcrImage();
    });
    // Overlay → Main: cancelled
    electron_1.ipcMain.on("overlay-cancel", (event) => {
        if (!fromOverlay(event))
            return;
        overlayWindow?.destroy();
        overlayWindow = null;
        restoreAfterCapture();
    });
    // Renderer → Main: take the captured image (one-shot)
    electron_1.ipcMain.handle("consume-pending-ocr-image", (event) => {
        if (!fromApp(event))
            return null;
        const img = pendingOcrImage;
        pendingOcrImage = null;
        return img;
    });
    electron_1.ipcMain.handle("copy-to-clipboard", (event, text) => {
        if (!fromApp(event) || typeof text !== "string")
            return false;
        electron_1.clipboard.writeText(text);
        return true;
    });
    electron_1.ipcMain.handle("get-settings", () => loadSettings());
    electron_1.ipcMain.handle("save-settings", (event, settings) => {
        if (!fromApp(event) || !settings || typeof settings !== "object")
            return false;
        const clean = {};
        if (typeof settings.shortcut === "string")
            clean.shortcut = settings.shortcut;
        if (typeof settings.startWithWindows === "boolean")
            clean.startWithWindows = settings.startWithWindows;
        if (typeof settings.minimizeToTray === "boolean")
            clean.minimizeToTray = settings.minimizeToTray;
        saveSettings(clean);
        if (clean.shortcut)
            registerShortcut();
        if (typeof clean.startWithWindows === "boolean") {
            electron_1.app.setLoginItemSettings({
                openAtLogin: clean.startWithWindows,
                path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
            });
        }
        return true;
    });
    electron_1.ipcMain.handle("open-external", (event, url) => {
        if (!fromApp(event) || typeof url !== "string" || !/^https?:\/\//.test(url))
            return;
        electron_1.shell.openExternal(url);
    });
    electron_1.ipcMain.handle("trigger-capture", (event) => {
        if (!fromApp(event))
            return;
        triggerScreenCapture();
    });
    electron_1.ipcMain.handle("get-platform", () => process.platform);
    electron_1.ipcMain.handle("get-app-version", () => electron_1.app.getVersion());
    electron_1.ipcMain.handle("navigate-to", (event, routePath) => {
        if (!fromApp(event) || typeof routePath !== "string")
            return;
        if (!routePath.startsWith("/") || routePath.startsWith("//"))
            return;
        mainWindow?.webContents.send("navigate-to", routePath);
    });
    // ── Desktop status / API key management (key never sent back to renderer) ──
    electron_1.ipcMain.handle("get-desktop-status", (event) => (fromApp(event) ? getDesktopStatus() : null));
    electron_1.ipcMain.handle("set-gemini-api-key", async (event, key) => {
        if (!fromApp(event))
            return { ok: false, error: "forbidden" };
        const trimmed = typeof key === "string" ? key.trim() : "";
        if (!trimmed || trimmed.length > 256 || /\s/.test(trimmed)) {
            return { ok: false, error: "API key ไม่ถูกต้อง" };
        }
        try {
            writeSavedApiKey(trimmed);
            await restartNextServer();
            return { ok: true, status: getDesktopStatus() };
        }
        catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    });
    electron_1.ipcMain.handle("clear-gemini-api-key", async (event) => {
        if (!fromApp(event))
            return { ok: false, error: "forbidden" };
        try {
            fs.rmSync(API_KEY_FILE, { force: true });
            await restartNextServer();
            return { ok: true, status: getDesktopStatus() };
        }
        catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    });
    electron_1.ipcMain.handle("open-user-data-folder", (event) => {
        if (!fromApp(event))
            return;
        electron_1.shell.openPath(USER_DATA);
    });
}
// ─── App Quit ─────────────────────────────────────────────────────────────────
function cleanupSmokeProfile() {
    if (!USER_DATA_CONFIG.isTemporarySmokeProfile)
        return;
    // When launched via scripts/launch-electron-sanitized.cjs, the parent launcher
    // performs authoritative post-exit cleanup after all Windows file handles close.
    if (USER_DATA_CONFIG.managedExternallyByLauncher)
        return;
    if (!fs.existsSync(USER_DATA))
        return;
    if (!(0, user_data_1.isSafeTemporarySmokeProfilePath)(USER_DATA, os.tmpdir(), USER_DATA_CONFIG.reservedDirs)) {
        console.error(`[Kotoba] Refusing unsafe smoke profile cleanup path: ${USER_DATA}`);
        return;
    }
    try {
        fs.rmSync(USER_DATA, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 150,
        });
    }
    catch (err) {
        const code = err && typeof err === "object" && "code" in err ? String(err.code) : "UNKNOWN";
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[Kotoba] Smoke profile cleanup could not remove ${USER_DATA} during in-process shutdown (${code}: ${msg}). Use scripts/launch-electron-sanitized.cjs for post-exit Windows cleanup.`);
    }
}
function quitApp() {
    isQuitting = true;
    electron_1.app.quit();
}
// ─── App Lifecycle ────────────────────────────────────────────────────────────
if (gotLock) {
    electron_1.app.on("second-instance", () => showMainWindow());
    electron_1.app.whenReady().then(async () => {
        electron_1.app.setAppUserModelId("com.kotoba.translator");
        console.log(`[Kotoba] mode=${APP_MODE}, version=${electron_1.app.getVersion()}, userData=${USER_DATA}`);
        setupIPC();
        createMainWindow();
        createTray();
        registerShortcut();
        await bootApp();
        if (IS_SMOKE_TEST) {
            try {
                const loadedUrl = mainWindow?.webContents.getURL();
                const title = mainWindow?.webContents.getTitle();
                const bridgeOk = await mainWindow?.webContents.executeJavaScript("Boolean(window.electronAPI && window.electronAPI.isElectron)");
                const bridgeVersion = await mainWindow?.webContents.executeJavaScript("window.electronAPI && window.electronAPI.getAppVersion ? window.electronAPI.getAppVersion() : null");
                const apiStatus = await mainWindow?.webContents.executeJavaScript("fetch('/api/status').then(r => r.json())");
                const report = {
                    at: new Date().toISOString(),
                    loadedUrl,
                    title,
                    bridgeOk,
                    bridgeVersion,
                    apiStatus,
                    desktopStatus: getDesktopStatus(),
                    serverRunning: !!serverProc,
                };
                console.log("[Kotoba SmokeTest]", JSON.stringify(report));
            }
            catch (err) {
                console.error("[Kotoba SmokeTest Error]", err);
            }
            finally {
                await stopNextServer();
                quitApp();
            }
            return;
        }
        electron_1.app.on("activate", () => showMainWindow());
    });
    electron_1.app.on("window-all-closed", () => {
        // With "minimize to tray" the main window only hides, so this fires only on real close.
        if (process.platform !== "darwin")
            quitApp();
    });
    electron_1.app.on("before-quit", () => {
        isQuitting = true;
        try {
            electron_1.session.defaultSession.flushStorageData(); // make sure localStorage is on disk
        }
        catch {
            /* ignore */
        }
        electron_1.globalShortcut.unregisterAll();
        serverStopping = true;
        serverProc?.kill();
    });
    electron_1.app.on("will-quit", () => {
        electron_1.globalShortcut.unregisterAll();
        tray?.destroy();
        tray = null;
        cleanupSmokeProfile();
    });
}
//# sourceMappingURL=main.js.map