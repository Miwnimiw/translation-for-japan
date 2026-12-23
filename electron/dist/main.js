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
const crypto = __importStar(require("crypto"));
const perf_hooks_1 = require("perf_hooks");
const user_data_1 = require("./user-data");
const perf_1 = require("./perf");
const capture_math_1 = require("./capture-math");
const ocr_job_1 = require("./ocr-job");
const win_ocr_protocol_1 = require("./win-ocr-protocol");
const win_ocr_1 = require("./win-ocr");
const image_hash_1 = require("./image-hash");
const ocr_cache_1 = require("./ocr-cache");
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
const CLOUD_KEYS_FILE = path.join(USER_DATA, "cloud-ai-keys.bin");
const OCR_CACHE_FILE = path.join(USER_DATA, "ocr-cache.json");
const GEMINI_OCR_CACHE_MODEL_VERSION = "gemini-ocr-v3";
const WIN_OCR_CACHE_MODEL_VERSION = "winrt-v1";
const LOG_DIR = path.join(USER_DATA, "logs");
const ocrDiskCache = (0, ocr_cache_1.createPersistentOcrCache)({ filePath: OCR_CACHE_FILE });
// ─── Single instance ──────────────────────────────────────────────────────────
const gotLock = electron_1.app.requestSingleInstanceLock();
if (!gotLock) {
    electron_1.app.quit();
}
// ─── State ────────────────────────────────────────────────────────────────────
let mainWindow = null;
let overlayWindow = null;
let overlayCreatePromise = null;
let overlayIdleTimer = null;
let overlayPrewarmTimer = null;
let tray = null;
let serverProc = null;
let serverStopping = false;
let nextServerReady = false;
let isQuitting = false;
let shortcutRegistered = false;
let captureInProgress = false;
let hiddenForCapture = false;
let mainWindowHiddenAtMs = 0;
let pendingMainNavigation = null;
let armedCapture = null;
const DEFAULT_SETTINGS = {
    shortcut: "CommandOrControl+Shift+E",
    startWithWindows: false,
    minimizeToTray: true,
    ocrEngine: "auto",
    defaultLanguage: "Japanese",
};
function normalizeOcrEngine(raw) {
    return raw === "auto" || raw === "windows" || raw === "gemini" ? raw : "auto";
}
function normalizePreferredLanguage(raw) {
    return raw === "English" ? "English" : "Japanese";
}
function loadSettings() {
    try {
        if (fs.existsSync(SETTINGS_FILE)) {
            const raw = fs.readFileSync(SETTINGS_FILE, "utf-8");
            const parsed = JSON.parse(raw);
            const merged = {
                ...DEFAULT_SETTINGS,
                ...parsed,
                ocrEngine: normalizeOcrEngine(parsed?.ocrEngine),
                defaultLanguage: normalizePreferredLanguage(parsed?.defaultLanguage),
            };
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
const CLOUD_KEY_PROVIDERS = [
    "openai",
    "openrouter",
    "groq",
    "deepseek",
    "anthropic",
    "custom",
];
const CLOUD_KEY_ENV_MAP = {
    openai: { kotoba: "KOTOBA_CLOUD_KEY_OPENAI", std: "OPENAI_API_KEY" },
    openrouter: { kotoba: "KOTOBA_CLOUD_KEY_OPENROUTER", std: "OPENROUTER_API_KEY" },
    groq: { kotoba: "KOTOBA_CLOUD_KEY_GROQ", std: "GROQ_API_KEY" },
    deepseek: { kotoba: "KOTOBA_CLOUD_KEY_DEEPSEEK", std: "DEEPSEEK_API_KEY" },
    anthropic: { kotoba: "KOTOBA_CLOUD_KEY_ANTHROPIC", std: "ANTHROPIC_API_KEY" },
    custom: { kotoba: "KOTOBA_CLOUD_KEY_CUSTOM", std: "CUSTOM_AI_API_KEY" },
};
function isCloudKeyProviderId(value) {
    return typeof value === "string" && Object.prototype.hasOwnProperty.call(CLOUD_KEY_ENV_MAP, value);
}
function readSavedCloudApiKeys() {
    try {
        if (!fs.existsSync(CLOUD_KEYS_FILE))
            return {};
        if (!electron_1.safeStorage.isEncryptionAvailable()) {
            console.error("[Kotoba] safeStorage encryption is unavailable; cannot read saved cloud API keys.");
            return {};
        }
        const buf = fs.readFileSync(CLOUD_KEYS_FILE);
        const decrypted = electron_1.safeStorage.decryptString(buf);
        const parsed = JSON.parse(decrypted);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
            return {};
        const out = {};
        for (const id of CLOUD_KEY_PROVIDERS) {
            const val = parsed[id];
            if (typeof val === "string" && val.trim()) {
                out[id] = val.trim();
            }
        }
        return out;
    }
    catch (err) {
        console.error("[Kotoba] Could not decrypt saved cloud API keys:", err instanceof Error ? err.message : "decrypt_error");
        return {};
    }
}
function writeSavedCloudApiKeys(keys) {
    if (!electron_1.safeStorage.isEncryptionAvailable()) {
        throw new Error("ระบบเข้ารหัสของ Windows (safeStorage) ไม่พร้อมใช้งาน ไม่สามารถบันทึก API Key แบบไม่เข้ารหัสได้");
    }
    const clean = {};
    for (const id of CLOUD_KEY_PROVIDERS) {
        const val = keys[id];
        if (typeof val === "string" && val.trim()) {
            clean[id] = val.trim();
        }
    }
    if (Object.keys(clean).length === 0) {
        fs.rmSync(CLOUD_KEYS_FILE, { force: true });
        return;
    }
    const encrypted = electron_1.safeStorage.encryptString(JSON.stringify(clean));
    fs.writeFileSync(CLOUD_KEYS_FILE, encrypted);
}
function readEnvFileVar(varName) {
    if (electron_1.app.isPackaged || !IS_DEV)
        return null;
    const envLocal = path.join(PROJECT_ROOT, ".env.local");
    if (!fs.existsSync(envLocal))
        return null;
    const prefix = `${varName}=`;
    const match = fs
        .readFileSync(envLocal, "utf-8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith(prefix));
    const value = match?.slice(prefix.length).trim();
    return value || null;
}
function resolveAllCloudApiKeys() {
    const saved = readSavedCloudApiKeys();
    const keys = {};
    const statuses = {};
    for (const id of CLOUD_KEY_PROVIDERS) {
        const envNames = CLOUD_KEY_ENV_MAP[id];
        if (saved[id]) {
            keys[id] = saved[id];
            statuses[id] = { configured: true, source: "saved" };
            continue;
        }
        const fromEnv = process.env[envNames.kotoba]?.trim() || process.env[envNames.std]?.trim() || "";
        if (fromEnv) {
            keys[id] = fromEnv;
            statuses[id] = { configured: true, source: "environment" };
            continue;
        }
        const fromFile = readEnvFileVar(envNames.kotoba) || readEnvFileVar(envNames.std);
        if (fromFile) {
            keys[id] = fromFile;
            statuses[id] = { configured: true, source: "env-file" };
            continue;
        }
        keys[id] = null;
        statuses[id] = { configured: false, source: "none" };
    }
    return { keys, statuses };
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
async function waitForPortFree(port, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await isPortFree(port))
            return true;
        await new Promise((r) => setTimeout(r, 100));
    }
    return isPortFree(port);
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
    nextServerReady = false;
    if (IS_DEV) {
        // `npm run electron:dev` already runs `next dev -p 3399`
        await waitForUrl(NEXT_URL, 120000);
        nextServerReady = true;
        return;
    }
    const entry = getServerEntry();
    if (!fs.existsSync(entry)) {
        throw new Error(`Bundled Next.js server not found:\n${entry}\n\n` +
            (electron_1.app.isPackaged
                ? "The installation appears to be incomplete. Please reinstall Kotoba."
                : 'Run "npm run build" first (it creates .next/standalone).'));
    }
    if (!(await waitForPortFree(NEXT_PORT, 5000))) {
        throw new PortInUseError(`Port ${NEXT_PORT} is already in use by another program.\n` +
            `พอร์ต ${NEXT_PORT} ถูกโปรแกรมอื่นใช้งานอยู่ กรุณาปิดโปรแกรมนั้นแล้วลองใหม่`);
    }
    const { key } = resolveApiKey();
    const { keys: cloudKeys } = resolveAllCloudApiKeys();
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
    for (const id of CLOUD_KEY_PROVIDERS) {
        const envNames = CLOUD_KEY_ENV_MAP[id];
        const resolvedVal = cloudKeys[id];
        if (resolvedVal)
            env[envNames.kotoba] = resolvedVal;
        else
            delete env[envNames.kotoba];
    }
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
        nextServerReady = false;
        logServer(`=== server exited with code ${code} ===\n`);
        if (serverProc === proc)
            serverProc = null;
        if (!serverStopping && !isQuitting) {
            console.error(`[Kotoba] Next.js server exited unexpectedly (code ${code})`);
        }
    });
    await waitForUrl(`http://${SERVER_HOST}:${NEXT_PORT}/`, 60000, () => alive);
    nextServerReady = true;
}
async function ensureNextServerReady(signal) {
    if (signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
    }
    if (nextServerReady)
        return;
    await waitForUrl(`http://${SERVER_HOST}:${NEXT_PORT}/`, 30000, () => !signal?.aborted && !isQuitting);
    if (signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
    }
    nextServerReady = true;
}
function stopNextServer() {
    nextServerReady = false;
    const proc = serverProc;
    if (!proc)
        return Promise.resolve();
    serverStopping = true;
    return new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const done = () => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            resolve();
        };
        proc.once("exit", done);
        proc.kill();
        timer = setTimeout(done, 3000);
    });
}
let serverRestartQueue = Promise.resolve();
async function restartNextServer() {
    if (IS_DEV)
        return;
    const run = serverRestartQueue.then(async () => {
        await stopNextServer();
        await waitForPortFree(NEXT_PORT, 5000);
        await startNextServer();
    });
    serverRestartQueue = run.catch(() => { });
    return run;
}
// ─── Main Window ──────────────────────────────────────────────────────────────
const LOADING_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Kotoba</title>
<style>html,body{height:100%;margin:0;background:#0f172a;color:#cbd5e1;font-family:"Segoe UI",sans-serif;
display:flex;align-items:center;justify-content:center}.w{text-align:center}.k{font-size:56px;color:#fff}
.s{margin-top:12px;font-size:13px;opacity:.7}</style></head><body><div class="w"><div class="k">言葉</div>
<div class="s">Kotoba กำลังเริ่มต้น…</div></div></body></html>`;
function isAppUrl(url) {
    if (url === NEXT_URL || url.startsWith(NEXT_URL + "/") || url.startsWith(NEXT_URL + "?")) {
        return true;
    }
    try {
        const parsed = new URL(url);
        return (parsed.protocol === "http:" &&
            (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
            Number(parsed.port || 80) === NEXT_PORT);
    }
    catch {
        return false;
    }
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
    // Enable native right-click Cut/Copy/Paste context menu on inputs and textareas
    win.webContents.on("context-menu", (_event, params) => {
        if (!params.isEditable && !params.selectionText)
            return;
        const template = [];
        if (params.isEditable) {
            template.push({ label: "Cut", role: "cut", enabled: params.editFlags.canCut }, { label: "Copy", role: "copy", enabled: params.editFlags.canCopy }, { label: "Paste", role: "paste", enabled: params.editFlags.canPaste }, { type: "separator" }, { label: "Select All", role: "selectAll", enabled: params.editFlags.canSelectAll });
        }
        else if (params.selectionText) {
            template.push({ label: "Copy", role: "copy" });
        }
        if (template.length > 0) {
            electron_1.Menu.buildFromTemplate(template).popup({ window: win });
        }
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
    // Flush any queued route navigation (e.g. capture completed while mainWindow was still booting)
    win.webContents.on("did-finish-load", () => {
        if (!pendingMainNavigation)
            return;
        const loaded = win.webContents.getURL();
        if (!isAppUrl(loaded))
            return;
        const targetRoute = pendingMainNavigation;
        pendingMainNavigation = null;
        if (new URL(loaded).pathname !== targetRoute) {
            win.webContents.send("navigate-to", targetRoute);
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
// ─── Screen Capture Overlay (Phase 1 Instant Overlay + Phase 2 OcrJob) ────────
const OVERLAY_PREWARM_DELAY_MS = 2000;
const OVERLAY_IDLE_RECLAIM_MS = 10 * 60 * 1000; // 10 min idle → destroy hidden overlay to reclaim RAM
const OVERLAY_HIDE_SETTLE_MS = 40; // ~2 frames after overlay.hide() before desktopCapturer
const MAIN_HIDE_MIN_SETTLE_MS = 60; // guard if mouseup arrives < 60ms after non-blocking mainWindow.hide()
const MIN_SELECTION_DIP = 10;
const capturePerf = (0, perf_1.createCapturePerfRecorder)(() => process.env.KOTOBA_PERF === "1" || !electron_1.app.isPackaged);
const perfMark = (name) => capturePerf.mark(name);
const perfFlush = (label) => capturePerf.flush(label);
function getWinOcrWorkerScriptPath() {
    return electron_1.app.isPackaged
        ? path.join(process.resourcesPath, "ocr", "win-ocr-worker.ps1")
        : path.join(PROJECT_ROOT, "electron", "resources", "win-ocr-worker.ps1");
}
const winOcrWorker = (0, win_ocr_1.createWindowsOcrWorkerManager)({
    scriptPath: getWinOcrWorkerScriptPath(),
    tempDir: electron_1.app.getPath("temp"),
});
async function dispatchGeminiCrop(crop, signal) {
    await ensureNextServerReady(signal);
    return (0, ocr_job_1.dispatchOcrToLocalServer)(`http://${SERVER_HOST}:${NEXT_PORT}/api/ocr`, crop, signal);
}
const ocrJobManager = (0, ocr_job_1.createOcrJobManager)({
    dispatch: async (crop, signal, options) => {
        const route = (0, win_ocr_protocol_1.isTallNarrowCrop)(crop.width, crop.height) ? "vertical" : "normal";
        const desktopSettings = loadSettings();
        const geminiLangKey = desktopSettings.defaultLanguage;
        const lookupCache = (engine, language, modelVersion) => {
            if (options?.bypassCache || !crop.sha256)
                return null;
            const hit = ocrDiskCache.lookup({
                sha256: crop.sha256,
                width: crop.width,
                height: crop.height,
                engine,
                language,
                route,
                modelVersion,
            });
            if (!hit)
                return null;
            capturePerf.logMetric("cache_hit", {
                engine: hit.entry.engine,
                route: hit.entry.route,
                language: hit.entry.language,
                matchType: hit.matchType,
                hammingDistance: hit.hammingDistance,
            });
            return {
                text: hit.entry.text,
                httpStatus: 200,
                engine: hit.entry.engine,
                fromCache: true,
                cacheMatchType: hit.matchType,
            };
        };
        const storeCache = (text, engine, language, modelVersion, overwriteSameCrop = false) => {
            if (signal.aborted || !text.trim() || !crop.sha256)
                return;
            ocrDiskCache.store({
                sha256: crop.sha256,
                width: crop.width,
                height: crop.height,
                text: text.trim(),
                engine,
                language,
                route,
                modelVersion,
            }, overwriteSameCrop ? { overwriteSameCrop: true } : undefined);
        };
        if (options?.forceEngine === "gemini") {
            capturePerf.logMetric("route", { engine: "gemini", reason: "reread_forced_gemini" });
            const res = await dispatchGeminiCrop(crop, signal);
            if (!signal.aborted && res.text && res.text.trim().length > 0) {
                storeCache(res.text.trim(), "gemini", geminiLangKey, GEMINI_OCR_CACHE_MODEL_VERSION, true);
            }
            return res;
        }
        let cachedLangs = winOcrWorker.getCachedLanguages();
        // Pre-route check before potentially booting the worker (e.g. gemini mode, non-win32, or vertical heuristic).
        const initialDecision = (0, win_ocr_protocol_1.decideOcrRoute)({
            platform: process.platform,
            ocrEngine: desktopSettings.ocrEngine,
            defaultLanguage: desktopSettings.defaultLanguage,
            cropWidth: crop.width,
            cropHeight: crop.height,
            availableLanguages: cachedLangs,
            workerAvailable: winOcrWorker.isSupported(),
        });
        if (initialDecision.action === "run-gemini") {
            const cachedGem = lookupCache("gemini", geminiLangKey, GEMINI_OCR_CACHE_MODEL_VERSION);
            if (cachedGem)
                return cachedGem;
            capturePerf.logMetric("route", { engine: "gemini", reason: initialDecision.reason });
            const res = await dispatchGeminiCrop(crop, signal);
            if (!signal.aborted && res.text && res.text.trim().length > 0) {
                storeCache(res.text.trim(), "gemini", geminiLangKey, GEMINI_OCR_CACHE_MODEL_VERSION);
            }
            return res;
        }
        if (initialDecision.action === "error") {
            throw new Error(initialDecision.message);
        }
        // If languages were not probed yet, probe once so we get exact installed WinRT language tags (e.g. "ja" vs "en-US").
        let decision = initialDecision;
        if (cachedLangs === null) {
            const probed = await winOcrWorker.getLanguageStatus(true);
            if (signal.aborted) {
                const err = new Error("Aborted");
                err.name = "AbortError";
                throw err;
            }
            cachedLangs = probed.checked && !probed.error ? probed.availableLanguages : [];
            decision = (0, win_ocr_protocol_1.decideOcrRoute)({
                platform: process.platform,
                ocrEngine: desktopSettings.ocrEngine,
                defaultLanguage: desktopSettings.defaultLanguage,
                cropWidth: crop.width,
                cropHeight: crop.height,
                availableLanguages: cachedLangs,
                workerAvailable: winOcrWorker.isSupported() && !probed.error,
            });
            if (decision.action === "run-gemini") {
                const cachedGem = lookupCache("gemini", geminiLangKey, GEMINI_OCR_CACHE_MODEL_VERSION);
                if (cachedGem)
                    return cachedGem;
                capturePerf.logMetric("route", { engine: "gemini", reason: decision.reason });
                const res = await dispatchGeminiCrop(crop, signal);
                if (!signal.aborted && res.text && res.text.trim().length > 0) {
                    storeCache(res.text.trim(), "gemini", geminiLangKey, GEMINI_OCR_CACHE_MODEL_VERSION);
                }
                return res;
            }
            if (decision.action === "error") {
                throw new Error(decision.message);
            }
        }
        const winLangKey = decision.langTag;
        const cachedWin = lookupCache("windows", winLangKey, WIN_OCR_CACHE_MODEL_VERSION);
        if (cachedWin)
            return cachedWin;
        // Attempt local Windows WinRT OCR (always prefer lossless 2x-upscaled PNG when prepared).
        const winBuffer = options?.localPngBuffer ?? crop.buffer;
        const winExt = options?.localPngBuffer
            ? "png"
            : crop.mimeType === "image/jpeg"
                ? "jpg"
                : "png";
        try {
            const winRes = await winOcrWorker.recognize(winBuffer, winExt, decision.langTag, signal);
            if (winRes.text && winRes.text.trim().length > 0) {
                capturePerf.logMetric("route", {
                    engine: "windows",
                    lang: winRes.lang || decision.langTag,
                    reason: decision.reason,
                });
                const cleanWinText = winRes.text.trim();
                storeCache(cleanWinText, "windows", winLangKey, WIN_OCR_CACHE_MODEL_VERSION);
                return {
                    text: cleanWinText,
                    httpStatus: 200,
                    engine: "windows",
                };
            }
            if (!decision.allowGeminiFallback) {
                throw new Error("Windows OCR ไม่พบข้อความที่อ่านได้ในพื้นที่นี้ (สามารถกด 'อ่านใหม่ด้วย AI' หรือเปลี่ยนเป็นโหมด Auto)");
            }
            const cachedFallbackGem = lookupCache("gemini", geminiLangKey, GEMINI_OCR_CACHE_MODEL_VERSION);
            if (cachedFallbackGem) {
                return { ...cachedFallbackGem, fallbackReason: "windows_empty_fallback" };
            }
            capturePerf.logMetric("route", { engine: "gemini", reason: "windows_empty_fallback" });
            const gemRes = await dispatchGeminiCrop(crop, signal);
            if (!signal.aborted && gemRes.text && gemRes.text.trim().length > 0) {
                storeCache(gemRes.text.trim(), "gemini", geminiLangKey, GEMINI_OCR_CACHE_MODEL_VERSION);
            }
            return { ...gemRes, engine: "gemini", fallbackReason: "windows_empty_fallback" };
        }
        catch (err) {
            if (signal.aborted || (err instanceof Error && err.name === "AbortError")) {
                throw err;
            }
            if (!decision.allowGeminiFallback) {
                throw err;
            }
            const fallbackReason = err instanceof Error && err.message === "WIN_OCR_TIMEOUT"
                ? "windows_timeout_fallback"
                : "windows_error_fallback";
            const cachedFallbackGem = lookupCache("gemini", geminiLangKey, GEMINI_OCR_CACHE_MODEL_VERSION);
            if (cachedFallbackGem) {
                return { ...cachedFallbackGem, fallbackReason };
            }
            capturePerf.logMetric("route", { engine: "gemini", reason: fallbackReason });
            const gemRes = await dispatchGeminiCrop(crop, signal);
            if (!signal.aborted && gemRes.text && gemRes.text.trim().length > 0) {
                storeCache(gemRes.text.trim(), "gemini", geminiLangKey, GEMINI_OCR_CACHE_MODEL_VERSION);
            }
            return { ...gemRes, engine: "gemini", fallbackReason };
        }
    },
    onUpdate: (snapshot) => {
        if (mainWindow && !mainWindow.isDestroyed() && isAppUrl(mainWindow.webContents.getURL())) {
            mainWindow.webContents.send("ocr-job-updated", snapshot);
        }
    },
    onPerfMark: perfMark,
    onPerfFlush: perfFlush,
});
function clearOverlayIdleTimer() {
    if (overlayIdleTimer) {
        clearTimeout(overlayIdleTimer);
        overlayIdleTimer = null;
    }
}
function scheduleOverlayIdleReclaim() {
    clearOverlayIdleTimer();
    if (isQuitting || !overlayWindow || overlayWindow.isDestroyed())
        return;
    overlayIdleTimer = setTimeout(() => {
        overlayIdleTimer = null;
        if (captureInProgress || armedCapture)
            return;
        destroyOverlayWindow();
    }, OVERLAY_IDLE_RECLAIM_MS);
}
function destroyOverlayWindow() {
    clearOverlayIdleTimer();
    overlayCreatePromise = null;
    const win = overlayWindow;
    overlayWindow = null;
    if (win && !win.isDestroyed()) {
        win.destroy();
    }
}
function restoreAfterCapture() {
    captureInProgress = false;
    if (hiddenForCapture && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
        mainWindow.showInactive();
    }
    hiddenForCapture = false;
}
function notifyCaptureError(message) {
    if (mainWindow && !mainWindow.isDestroyed() && isAppUrl(mainWindow.webContents.getURL())) {
        mainWindow.webContents.send("ocr-capture-error", message);
    }
    else {
        electron_1.dialog.showErrorBox("Kotoba – Screen Capture", message);
    }
}
function handleOverlayGone(reason) {
    clearOverlayIdleTimer();
    overlayWindow = null;
    overlayCreatePromise = null;
    if (captureInProgress || armedCapture) {
        armedCapture = null;
        restoreAfterCapture();
        perfFlush(reason);
    }
}
function ensureOverlayWindow() {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
        return Promise.resolve(overlayWindow);
    }
    if (overlayCreatePromise) {
        return overlayCreatePromise;
    }
    const primaryBounds = electron_1.screen.getPrimaryDisplay().bounds;
    const creation = (async () => {
        const win = new electron_1.BrowserWindow({
            x: primaryBounds.x,
            y: primaryBounds.y,
            width: primaryBounds.width,
            height: primaryBounds.height,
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
        win.on("closed", () => {
            if (overlayWindow === win) {
                handleOverlayGone("closed");
            }
        });
        win.webContents.on("render-process-gone", () => {
            if (overlayWindow === win) {
                if (!win.isDestroyed()) {
                    win.destroy();
                }
                handleOverlayGone("crashed");
            }
        });
        await win.loadFile(OVERLAY_HTML);
        if (win.isDestroyed()) {
            throw new Error("Overlay window was destroyed before finishing load");
        }
        overlayWindow = win;
        return win;
    })();
    overlayCreatePromise = creation.finally(() => {
        if (overlayCreatePromise === creation) {
            overlayCreatePromise = null;
        }
    });
    return overlayCreatePromise;
}
async function triggerScreenCapture() {
    if (captureInProgress) {
        if (overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.focus();
        }
        return;
    }
    captureInProgress = true;
    clearOverlayIdleTimer();
    perfMark("hotkey");
    try {
        // Non-blocking hide: capture happens at mouseup, so Kotoba is already gone without a 250ms sleep.
        hiddenForCapture = false;
        mainWindowHiddenAtMs = 0;
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
            hiddenForCapture = true;
            mainWindowHiddenAtMs = perf_hooks_1.performance.now();
            mainWindow.hide();
        }
        perfMark("hide_done");
        const display = electron_1.screen.getDisplayNearestPoint(electron_1.screen.getCursorScreenPoint());
        const win = await ensureOverlayWindow();
        perfMark("overlay_ready");
        if (win.isDestroyed()) {
            throw new Error("Overlay window is unavailable");
        }
        const token = crypto.randomUUID();
        armedCapture = {
            token,
            displayId: display.id,
            displayBounds: { ...display.bounds },
            displayScale: display.scaleFactor || 1,
        };
        win.setBounds(display.bounds);
        win.setAlwaysOnTop(true, "screen-saver");
        win.webContents.send("overlay-arm", { token });
        win.show();
        win.focus();
        perfMark("overlay_shown");
    }
    catch (err) {
        console.error("[Kotoba] Screen capture error:", err);
        armedCapture = null;
        destroyOverlayWindow();
        restoreAfterCapture();
        perfFlush("error");
        notifyCaptureError(err instanceof Error ? err.message : String(err));
    }
}
/** Focus Kotoba and route the renderer to /ocr without losing navigation during startup. */
function deliverOcrRoute() {
    if (!mainWindow || mainWindow.isDestroyed()) {
        pendingMainNavigation = null;
        const win = createMainWindow();
        win.loadURL(`${NEXT_URL}/ocr`);
        return;
    }
    showMainWindow();
    const current = mainWindow.webContents.getURL();
    if (!isAppUrl(current)) {
        pendingMainNavigation = "/ocr";
        return;
    }
    pendingMainNavigation = null;
    if (new URL(current).pathname !== "/ocr") {
        mainWindow.webContents.send("navigate-to", "/ocr");
    }
}
const MAX_UPLOAD_OCR_BUFFER_BYTES = 8 * 1024 * 1024;
const ALLOWED_UPLOAD_OCR_MIMES = new Set([
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/webp",
]);
/**
 * Shared OCR crop pipeline used by both desktop screen capture and Desktop image uploads:
 * 1) Original-pixel blank/flat guard
 * 2) Lossless Windows WinRT OCR candidate PNG (when engine !== "gemini")
 * 3) Clamped Gemini-ready PNG/JPEG crop + SHA-256 cache hash
 */
function prepareNativeImageForOcr(rawCroppedImage) {
    if (rawCroppedImage.isEmpty()) {
        return { ok: false, blank: false, message: "ไม่สามารถอ่านข้อมูลรูปภาพได้" };
    }
    const croppedSize = rawCroppedImage.getSize();
    if (croppedSize.width <= 0 || croppedSize.height <= 0) {
        return { ok: false, blank: false, message: "ขนาดรูปภาพไม่ถูกต้อง" };
    }
    // Original-pixel blank/flat/gradient/border-only guard + conservative uniform-margin auto-trim
    let workingImage = rawCroppedImage;
    let workingSize = croppedSize;
    try {
        const rawBitmap = rawCroppedImage.toBitmap();
        const blankMetrics = (0, image_hash_1.detectBlankFromPixels)(rawBitmap, "bgra", croppedSize.width, croppedSize.height);
        if (blankMetrics.isLikelyBlank) {
            return {
                ok: false,
                blank: true,
                message: "พื้นที่ที่เลือกไม่มีข้อความ (ภาพพื้นหลังเรียบ) กรุณาลากเลือกบริเวณที่มีตัวหนังสือ",
            };
        }
        const contentBox = (0, capture_math_1.computeContentBoundingBox)(rawBitmap, "bgra", croppedSize.width, croppedSize.height);
        if (contentBox.trimmed) {
            const trimmed = rawCroppedImage.crop({
                x: contentBox.x,
                y: contentBox.y,
                width: contentBox.width,
                height: contentBox.height,
            });
            if (!trimmed.isEmpty()) {
                workingImage = trimmed;
                workingSize = trimmed.getSize();
            }
        }
    }
    catch {
        // Safe-default: never block capture if blank detection or auto-trim fails unexpectedly.
    }
    const desktopSettings = loadSettings();
    const useWindowsCandidate = process.platform === "win32" && desktopSettings.ocrEngine !== "gemini";
    // Prepare lossless (2x-upscaled for small text) PNG specifically for local Windows WinRT OCR
    // so JPEG ringing never degrades small Japanese punctuation (、, 。, ゛, ゜, ー).
    let localPngBuffer;
    let winDims = null;
    if (useWindowsCandidate) {
        winDims = (0, capture_math_1.computeWindowsOcrDimensions)(workingSize.width, workingSize.height);
        const winImage = winDims.resized
            ? workingImage.resize({
                width: winDims.width,
                height: winDims.height,
                quality: "best",
            })
            : workingImage;
        localPngBuffer = winImage.toPNG();
    }
    // Prepare compact Gemini-ready crop (clamped <= CROP_MAX_LONGEST_EDGE_PX, smart PNG vs JPEG q=90).
    const clamped = (0, capture_math_1.computeClampedDimensions)(workingSize.width, workingSize.height, capture_math_1.CROP_MAX_LONGEST_EDGE_PX);
    const geminiImage = clamped.resized
        ? workingImage.resize({
            width: clamped.width,
            height: clamped.height,
            quality: "best",
        })
        : workingImage;
    const geminiPng = !clamped.resized && winDims && !winDims.resized && localPngBuffer
        ? localPngBuffer
        : geminiImage.toPNG();
    // Skip JPEG encoding completely when lossless PNG is already compact (<= 120 KB):
    // faster capture and zero chroma blur on small Japanese kana (っ/つ, ょ/よ).
    const geminiJpeg = geminiPng.length > capture_math_1.CROP_LOSSLESS_PNG_MAX_BYTES
        ? geminiImage.toJPEG(capture_math_1.CROP_JPEG_QUALITY)
        : Buffer.alloc(0);
    const encoded = (0, capture_math_1.chooseCropEncoding)(geminiPng, geminiJpeg);
    capturePerf.logMetric("encode", {
        pngBytes: encoded.pngBytes,
        jpegBytes: encoded.jpegBytes,
        chosenBytes: encoded.chosenBytes,
        mime: encoded.mimeType,
        width: clamped.width,
        height: clamped.height,
        resized: clamped.resized,
        ...(winDims && localPngBuffer
            ? {
                winOcrWidth: winDims.width,
                winOcrHeight: winDims.height,
                winOcrUpscaled: winDims.upscaled,
                winOcrPngBytes: localPngBuffer.length,
            }
            : {}),
    });
    const cropSha256 = crypto.createHash("sha256").update(encoded.buffer).digest("hex");
    return {
        ok: true,
        crop: {
            buffer: encoded.buffer,
            mimeType: encoded.mimeType,
            filename: encoded.filename,
            width: clamped.width,
            height: clamped.height,
            capturedAt: Date.now(),
            sha256: cropSha256,
        },
        initialEngine: useWindowsCandidate ? "windows" : "gemini",
        localPngBuffer,
    };
}
async function handleRegionSelected(payload) {
    const armed = armedCapture;
    if (!armed)
        return;
    if (!payload ||
        typeof payload !== "object" ||
        typeof payload.token !== "string" ||
        payload.token !== armed.token) {
        return;
    }
    const { x, y, width, height } = payload;
    if (typeof x !== "number" ||
        typeof y !== "number" ||
        typeof width !== "number" ||
        typeof height !== "number" ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(width) ||
        !Number.isFinite(height)) {
        return;
    }
    if (width < MIN_SELECTION_DIP || height < MIN_SELECTION_DIP) {
        return;
    }
    if (x >= armed.displayBounds.width ||
        y >= armed.displayBounds.height ||
        x + width <= 0 ||
        y + height <= 0) {
        return;
    }
    armedCapture = null;
    perfMark("region_received");
    try {
        if (overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.hide();
            scheduleOverlayIdleReclaim();
        }
        // Wait for ~2 frames after overlay hide (and enforce >= 60ms after non-blocking mainWindow.hide).
        const mainHideRemaining = hiddenForCapture && mainWindowHiddenAtMs > 0
            ? Math.max(0, MAIN_HIDE_MIN_SETTLE_MS - (perf_hooks_1.performance.now() - mainWindowHiddenAtMs))
            : 0;
        const settleWaitMs = Math.max(OVERLAY_HIDE_SETTLE_MS, Math.ceil(mainHideRemaining));
        if (settleWaitMs > 0) {
            await new Promise((r) => setTimeout(r, settleWaitMs));
        }
        const allDisplays = electron_1.screen.getAllDisplays();
        const display = allDisplays.find((d) => d.id === armed.displayId);
        if (!display) {
            throw new Error("หน้าจอที่เลือกถูกถอดออกระหว่างจับภาพ กรุณาลองใหม่");
        }
        const scale = display.scaleFactor || armed.displayScale || 1;
        const sources = await electron_1.desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: {
                width: Math.round(display.size.width * scale),
                height: Math.round(display.size.height * scale),
            },
        });
        perfMark("sources_done");
        if (!sources.length) {
            throw new Error("ไม่พบหน้าจอสำหรับจับภาพ (no screen sources available)");
        }
        const source = (0, capture_math_1.selectDisplaySource)(sources, display.id, allDisplays.map((d) => d.id));
        if (!source) {
            throw new Error("ไม่สามารถระบุหน้าจอที่ตรงกับตำแหน่งเมาส์ได้บนระบบหลายหน้าจอ");
        }
        if (source.thumbnail.isEmpty()) {
            throw new Error("Windows ไม่อนุญาตให้จับภาพหน้าจอ (empty screenshot)");
        }
        const imageSize = source.thumbnail.getSize();
        const cropRect = (0, capture_math_1.computeCropRect)({ x, y, width, height }, { width: display.bounds.width, height: display.bounds.height }, imageSize);
        const rawCroppedImage = source.thumbnail.crop(cropRect);
        const prepared = prepareNativeImageForOcr(rawCroppedImage);
        if (!prepared.ok) {
            captureInProgress = false;
            hiddenForCapture = false;
            restoreAfterCapture();
            perfFlush(prepared.blank ? "blank_crop_skipped" : "invalid_crop");
            notifyCaptureError(prepared.message);
            return;
        }
        perfMark("crop_done");
        captureInProgress = false;
        hiddenForCapture = false;
        // Start OCR immediately in parallel with focusing mainWindow + navigating to /ocr.
        ocrJobManager.startJob(prepared.crop, prepared.initialEngine, prepared.localPngBuffer ? { localPngBuffer: prepared.localPngBuffer } : undefined);
        deliverOcrRoute();
    }
    catch (err) {
        console.error("[Kotoba] Screen capture error:", err);
        restoreAfterCapture();
        perfFlush("error");
        notifyCaptureError(err instanceof Error ? err.message : String(err));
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
    const { statuses: cloudKeyStatuses } = resolveAllCloudApiKeys();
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
        cloudKeyStatuses,
    };
}
function setupIPC() {
    // Overlay → Main: first paint after arm
    electron_1.ipcMain.on("overlay-painted", (event, token) => {
        if (!fromOverlay(event))
            return;
        if (typeof token !== "string" || !armedCapture || armedCapture.token !== token)
            return;
        perfMark("overlay_painted");
    });
    // Overlay → Main: region selected (DIP coordinates relative to overlay window)
    electron_1.ipcMain.on("region-selected", (event, payload) => {
        if (!fromOverlay(event))
            return;
        void handleRegionSelected(payload);
    });
    // Overlay → Main: cancelled (hide, never destroy, so the window stays warm)
    electron_1.ipcMain.on("overlay-cancel", (event, token) => {
        if (!fromOverlay(event))
            return;
        if (!armedCapture)
            return;
        if (typeof token === "string" && token !== armedCapture.token)
            return;
        armedCapture = null;
        if (overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.hide();
            scheduleOverlayIdleReclaim();
        }
        restoreAfterCapture();
        perfFlush("cancel");
    });
    // Renderer → Main: read current OCR job snapshot (never includes image bytes)
    electron_1.ipcMain.handle("get-current-ocr-job", (event) => {
        if (!fromApp(event))
            return null;
        return ocrJobManager.getCurrentSnapshot();
    });
    // Renderer → Main: cancel currently running OCR job
    electron_1.ipcMain.handle("cancel-ocr-job", (event) => {
        if (!fromApp(event))
            return null;
        return ocrJobManager.cancelCurrentJob();
    });
    // Renderer → Main: explicitly release retained crop bytes
    electron_1.ipcMain.handle("clear-retained-ocr-crop", (event) => {
        if (!fromApp(event))
            return;
        ocrJobManager.clearRetainedCrop();
    });
    // Renderer → Main: 1-click re-read the retained crop using Gemini AI Vision
    electron_1.ipcMain.handle("reread-ocr-job", (event) => {
        if (!fromApp(event))
            return null;
        return ocrJobManager.rereadWithGemini();
    });
    // Renderer → Main: route uploaded image files through Desktop ocrEngine (Windows OCR / Auto / Gemini) + ocrDiskCache
    electron_1.ipcMain.handle("run-ocr-on-image-buffer", (event, rawBytes, mimeType) => {
        if (!fromApp(event)) {
            return { ok: false, error: "forbidden" };
        }
        if (typeof mimeType === "string" && mimeType.trim() && !ALLOWED_UPLOAD_OCR_MIMES.has(mimeType.trim().toLowerCase())) {
            return { ok: false, error: "รองรับเฉพาะไฟล์รูปภาพ JPG, JPEG, PNG และ WEBP เท่านั้น" };
        }
        let buffer;
        if (Buffer.isBuffer(rawBytes)) {
            buffer = rawBytes;
        }
        else if (rawBytes instanceof Uint8Array) {
            buffer = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
        }
        else if (rawBytes instanceof ArrayBuffer) {
            buffer = Buffer.from(rawBytes);
        }
        else {
            return { ok: false, error: "ข้อมูลรูปภาพไม่ถูกต้อง" };
        }
        if (buffer.byteLength === 0) {
            return { ok: false, error: "ไฟล์รูปภาพว่างเปล่า" };
        }
        if (buffer.byteLength > MAX_UPLOAD_OCR_BUFFER_BYTES) {
            return { ok: false, error: "ไฟล์รูปภาพมีขนาดใหญ่เกินไป (สูงสุด 8MB)" };
        }
        const decoded = electron_1.nativeImage.createFromBuffer(buffer);
        if (decoded.isEmpty()) {
            return { ok: false, fallbackToHttp: true, error: "ไม่สามารถถอดรหัสรูปภาพด้วย NativeImage ได้" };
        }
        const prepared = prepareNativeImageForOcr(decoded);
        if (!prepared.ok) {
            return {
                ok: false,
                error: prepared.blank
                    ? "รูปภาพที่เลือกไม่มีข้อความ (ภาพพื้นหลังเรียบ) กรุณาเลือกรูปที่มีตัวหนังสือ"
                    : prepared.message,
            };
        }
        const job = ocrJobManager.startJob(prepared.crop, prepared.initialEngine, prepared.localPngBuffer ? { localPngBuffer: prepared.localPngBuffer } : undefined);
        return { ok: true, job };
    });
    // Renderer → Main: clear only this app's own persistent OCR cache file (no paths/args accepted)
    electron_1.ipcMain.handle("clear-ocr-cache", (event) => {
        if (!fromApp(event))
            return { ok: false, error: "Unauthorized" };
        try {
            const ok = ocrDiskCache.clear();
            return ok ? { ok: true } : { ok: false, error: "ไม่สามารถล้างแคชภาพ OCR ได้" };
        }
        catch {
            return { ok: false, error: "ไม่สามารถล้างแคชภาพ OCR ได้" };
        }
    });
    // Renderer → Main: Windows WinRT OCR availability & installed language packs
    electron_1.ipcMain.handle("get-windows-ocr-status", async (event) => {
        if (!fromApp(event))
            return null;
        return winOcrWorker.getLanguageStatus(true);
    });
    // Renderer → Main: allowlisted OCR render perf marks
    electron_1.ipcMain.on("ocr-perf-event", (event, markName) => {
        if (!fromApp(event))
            return;
        if (markName === "renderer_attached") {
            perfMark("renderer_attached");
        }
        else if (markName === "result_shown") {
            perfMark("result_shown");
            perfFlush("capture");
        }
    });
    electron_1.ipcMain.handle("copy-to-clipboard", (event, text) => {
        if (!fromApp(event) || typeof text !== "string")
            return false;
        electron_1.clipboard.writeText(text);
        return true;
    });
    electron_1.ipcMain.handle("get-settings", (event) => {
        if (!fromApp(event))
            return null;
        return loadSettings();
    });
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
        if (settings.ocrEngine === "auto" ||
            settings.ocrEngine === "windows" ||
            settings.ocrEngine === "gemini") {
            clean.ocrEngine = settings.ocrEngine;
        }
        if (settings.defaultLanguage === "Japanese" || settings.defaultLanguage === "English") {
            clean.defaultLanguage = settings.defaultLanguage;
        }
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
    // Read-only coarse host hardware metrics for the Local AI 3-tier advisory modal
    // (never exposes hostnames, usernames, CPU/GPU serials, or other identifiers).
    electron_1.ipcMain.handle("get-system-hardware-info", (event) => {
        if (!fromApp(event))
            return null;
        const totalRamGb = Math.max(1, Math.round(os.totalmem() / 1024 ** 3));
        const cpuCores = Math.max(1, os.cpus().length);
        return {
            totalRamGb,
            cpuCores,
            platform: process.platform,
        };
    });
    electron_1.ipcMain.handle("set-gemini-api-key", async (event, key) => {
        if (!fromApp(event))
            return { ok: false, error: "forbidden" };
        const trimmed = typeof key === "string"
            ? key.replace(/[\u200B-\u200D\uFEFF]/g, "").trim()
            : "";
        if (!trimmed || trimmed.length > 256 || /[\s\u0000-\u001F\u007F]/.test(trimmed)) {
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
    electron_1.ipcMain.handle("set-cloud-api-key", async (event, provider, key) => {
        if (!fromApp(event))
            return { ok: false, error: "forbidden" };
        if (!isCloudKeyProviderId(provider)) {
            return { ok: false, error: "ผู้ให้บริการ AI ไม่ถูกต้อง" };
        }
        const trimmed = typeof key === "string"
            ? key.replace(/[\u200B-\u200D\uFEFF]/g, "").trim()
            : "";
        if (!trimmed || trimmed.length > 512 || /[\s\u0000-\u001F\u007F]/.test(trimmed)) {
            return { ok: false, error: "API Key ไม่ถูกต้อง" };
        }
        try {
            const current = readSavedCloudApiKeys();
            current[provider] = trimmed;
            writeSavedCloudApiKeys(current);
            await restartNextServer();
            return { ok: true, status: getDesktopStatus() };
        }
        catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    });
    electron_1.ipcMain.handle("clear-cloud-api-key", async (event, provider) => {
        if (!fromApp(event))
            return { ok: false, error: "forbidden" };
        if (!isCloudKeyProviderId(provider)) {
            return { ok: false, error: "ผู้ให้บริการ AI ไม่ถูกต้อง" };
        }
        try {
            const current = readSavedCloudApiKeys();
            delete current[provider];
            writeSavedCloudApiKeys(current);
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
        // Pre-warm hidden overlay ~2s after startup finishes (never blocks boot).
        if (!IS_SMOKE_TEST && !isQuitting) {
            overlayPrewarmTimer = setTimeout(() => {
                overlayPrewarmTimer = null;
                if (isQuitting || overlayWindow)
                    return;
                void ensureOverlayWindow()
                    .then(() => {
                    if (!captureInProgress && !armedCapture) {
                        scheduleOverlayIdleReclaim();
                    }
                })
                    .catch((err) => {
                    console.warn("[Kotoba] Overlay pre-warm failed:", err);
                });
            }, OVERLAY_PREWARM_DELAY_MS);
        }
    });
    electron_1.app.on("window-all-closed", () => {
        // With "minimize to tray" the main window only hides, so this fires only on real close.
        if (process.platform !== "darwin")
            quitApp();
    });
    electron_1.app.on("before-quit", () => {
        isQuitting = true;
        if (overlayPrewarmTimer) {
            clearTimeout(overlayPrewarmTimer);
            overlayPrewarmTimer = null;
        }
        destroyOverlayWindow();
        ocrJobManager.dispose();
        winOcrWorker.dispose();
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