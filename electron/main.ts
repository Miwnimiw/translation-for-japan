import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  clipboard,
  screen,
  desktopCapturer,
  shell,
  dialog,
  session,
  safeStorage,
  utilityProcess,
} from "electron";
import * as path from "path";
import * as http from "http";
import * as net from "net";
import * as fs from "fs";
import * as os from "os";
import * as crypto from "crypto";
import { performance } from "perf_hooks";
import {
  resolveUserDataConfig,
  runSafeMigration,
  writeProfileMetadata,
  isWritableDirectory,
  isSafeTemporarySmokeProfilePath,
  AppRuntimeMode,
  MigrationResult,
} from "./user-data";
import { createCapturePerfRecorder } from "./perf";
import {
  WindowsMouseHookManager,
  isMouseShortcut,
  parseMouseShortcutSpec,
} from "./mouse-hook";
import {
  computeCropRect,
  selectDisplaySource,
  computeClampedDimensions,
  computeContentBoundingBox,
  computeWindowsOcrDimensions,
  chooseCropEncoding,
  CROP_MAX_LONGEST_EDGE_PX,
  CROP_JPEG_QUALITY,
  CROP_LOSSLESS_PNG_MAX_BYTES,
} from "./capture-math";
import {
  createOcrJobManager,
  dispatchOcrToLocalServer,
  OcrJobSnapshot,
} from "./ocr-job";
import {
  OcrEngineSetting,
  OcrRouteDecision,
  PreferredLanguageSetting,
  decideOcrRoute,
  isTallNarrowCrop,
} from "./win-ocr-protocol";
import { createWindowsOcrWorkerManager } from "./win-ocr";
import { detectBlankFromPixels } from "./image-hash";
import { OcrCacheRoute, createPersistentOcrCache } from "./ocr-cache";
import {
  createScreenOverlayManager,
  ScreenOverlayState,
} from "./screen-overlay";
import { createRoiCaptureWorker } from "./roi-capture";
import {
  createScreenOcrWatchManager,
  PinnedOcrRegion,
  ScreenOcrWatchConfig,
  ScreenOcrWatchState,
  ScreenOcrWatchTextEvent,
  validateLocalOcrLoopbackUrl,
} from "./screen-ocr-watch";
import {
  ActiveGameWindowInfo,
  createActiveWindowTracker,
} from "./active-window";
import {
  createHookBridgeManager,
  HookBridgeConfig,
  HookBridgeState,
  HookBridgeTextEvent,
} from "./hook-bridge";

// ─── Environment & Isolated User Data Profile ────────────────────────────────
// Modes:
//  - development: `npm run electron:dev`       → %APPDATA%\Kotoba-Dev
//  - preview:     `npm run electron:preview`   → %APPDATA%\Kotoba-Preview
//  - production:  installed Kotoba-Setup.exe   → %APPDATA%\Kotoba
//  - portable:    Kotoba-Portable.exe          → <PORTABLE_EXECUTABLE_DIR>\Kotoba-Data
//  - smoke-test:  --smoke-test                 → isolated os.tmpdir() folder
const IS_SMOKE_TEST =
  process.argv.includes("--smoke-test") || process.env.KOTOBA_SMOKE_TEST === "1";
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

let USER_DATA_CONFIG: ReturnType<typeof resolveUserDataConfig>;
try {
  USER_DATA_CONFIG = resolveUserDataConfig({
    isPackaged: app.isPackaged,
    appDataDir: app.getPath("appData"),
    nodeEnv: process.env.NODE_ENV,
    portableExecutableDir: process.env.PORTABLE_EXECUTABLE_DIR,
    portableExecutableFile: process.env.PORTABLE_EXECUTABLE_FILE,
    explicitUserDataDir: process.env.KOTOBA_USER_DATA_DIR,
    smokeProfileDir: process.env.KOTOBA_SMOKE_PROFILE_DIR,
    isSmokeTest: IS_SMOKE_TEST,
  });
  if (!isWritableDirectory(USER_DATA_CONFIG.userDataDir)) {
    throw new Error(`User data directory is not writable: ${USER_DATA_CONFIG.userDataDir}`);
  }
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  console.error("[Kotoba] Fatal user data profile error:", msg);
  if (!IS_SMOKE_TEST) {
    dialog.showErrorBox("Kotoba – Profile Error", msg);
  }
  app.exit(1);
  throw err;
}

const APP_MODE: AppRuntimeMode = USER_DATA_CONFIG.mode;
const IS_DEV = USER_DATA_CONFIG.isDev;
const IS_PREVIEW = USER_DATA_CONFIG.isPreview;
const IS_PORTABLE = USER_DATA_CONFIG.isPortable;
const USER_DATA = USER_DATA_CONFIG.userDataDir;

const MIGRATION_RESULT: MigrationResult = runSafeMigration(USER_DATA_CONFIG);
if (MIGRATION_RESULT.status === "migrated") {
  console.log(
    `[Kotoba] Migrated verified legacy production data from ${MIGRATION_RESULT.sourceDir}`
  );
} else if (MIGRATION_RESULT.status === "stopped-ambiguous-source") {
  console.warn(`[Kotoba] ${MIGRATION_RESULT.reason}`);
}

fs.mkdirSync(USER_DATA, { recursive: true });
app.setPath("userData", USER_DATA);
app.setPath("sessionData", USER_DATA);
if (!USER_DATA_CONFIG.isTemporarySmokeProfile) {
  writeProfileMetadata(USER_DATA, APP_MODE, app.getVersion());
}

const SETTINGS_FILE = path.join(USER_DATA, "settings.json");
const API_KEY_FILE = path.join(USER_DATA, "gemini-key.bin");
const CLOUD_KEYS_FILE = path.join(USER_DATA, "cloud-ai-keys.bin");
const OCR_CACHE_FILE = path.join(USER_DATA, "ocr-cache.json");
const GEMINI_OCR_CACHE_MODEL_VERSION = "gemini-ocr-v3";
const WIN_OCR_CACHE_MODEL_VERSION = "winrt-v1";
const LOG_DIR = path.join(USER_DATA, "logs");

const ocrDiskCache = createPersistentOcrCache({ filePath: OCR_CACHE_FILE });

// ─── Single instance ──────────────────────────────────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// ─── State ────────────────────────────────────────────────────────────────────
let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let overlayCreatePromise: Promise<BrowserWindow> | null = null;
let overlayIdleTimer: ReturnType<typeof setTimeout> | null = null;
let overlayPrewarmTimer: ReturnType<typeof setTimeout> | null = null;
let tray: Tray | null = null;
let serverProc: Electron.UtilityProcess | null = null;
let serverStopping = false;
let nextServerReady = false;
let isQuitting = false;
let shortcutRegistered = false;
let toggleShortcutRegistered = false;
let shortcutRecordingPaused = false;
let captureInProgress = false;
let hiddenForCapture = false;
let mainWindowHiddenAtMs = 0;
let pendingMainNavigation: string | null = null;

interface ArmedCaptureState {
  token: string;
  mode: "capture" | "pin-ocr";
  displayId: number;
  displayBounds: Electron.Rectangle;
  displayScale: number;
  restoreFramesVisible?: boolean;
}
let armedCapture: ArmedCaptureState | null = null;

// ─── Settings ─────────────────────────────────────────────────────────────────
interface AppSettings {
  shortcut: string;
  toggleWindowShortcut: string;
  startWithWindows: boolean;
  minimizeToTray: boolean;
  ocrEngine: OcrEngineSetting;
  defaultLanguage: PreferredLanguageSetting;
}

const DEFAULT_SETTINGS: AppSettings = {
  shortcut: "CommandOrControl+Shift+E",
  toggleWindowShortcut: "",
  startWithWindows: false,
  minimizeToTray: true,
  ocrEngine: "auto",
  defaultLanguage: "Japanese",
};

function normalizeOcrEngine(raw: unknown): OcrEngineSetting {
  return raw === "auto" || raw === "windows" || raw === "gemini" ? raw : "auto";
}

function normalizePreferredLanguage(raw: unknown): PreferredLanguageSetting {
  return raw === "English" ? "English" : "Japanese";
}

function loadSettings(): AppSettings {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = fs.readFileSync(SETTINGS_FILE, "utf-8");
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      const merged: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...parsed,
        shortcut: typeof parsed?.shortcut === "string" ? parsed.shortcut.trim() : DEFAULT_SETTINGS.shortcut,
        toggleWindowShortcut:
          typeof parsed?.toggleWindowShortcut === "string" ? parsed.toggleWindowShortcut.trim() : "",
        ocrEngine: normalizeOcrEngine(parsed?.ocrEngine),
        defaultLanguage: normalizePreferredLanguage(parsed?.defaultLanguage),
      };
      // Old builds defaulted to Ctrl+Shift+T; the Text Extractor shortcut is Ctrl+Shift+E.
      if (merged.shortcut === "CommandOrControl+Shift+T") merged.shortcut = DEFAULT_SETTINGS.shortcut;
      return merged;
    }
  } catch {
    // fall through to defaults
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(settings: Partial<AppSettings>): void {
  const updated = { ...loadSettings(), ...settings };
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(updated, null, 2), "utf-8");
}

// ─── Gemini API key (stored in userData, encrypted with Windows DPAPI) ───────
type KeySource = "saved" | "environment" | "env-file" | "none";

function readSavedApiKey(): string | null {
  try {
    if (!fs.existsSync(API_KEY_FILE)) return null;
    if (!safeStorage.isEncryptionAvailable()) {
      console.error("[Kotoba] safeStorage encryption is unavailable; cannot read saved API key.");
      return null;
    }
    const buf = fs.readFileSync(API_KEY_FILE);
    // Never accept unencrypted/base64 fallback payloads; require DPAPI encryption.
    if (buf.subarray(0, 4).toString("utf-8") === "b64:") {
      console.warn("[Kotoba] Refusing to load unencrypted legacy API key file.");
      return null;
    }
    return safeStorage.decryptString(buf);
  } catch (err) {
    console.error(
      "[Kotoba] Could not decrypt saved API key:",
      err instanceof Error ? err.message : "decrypt_error"
    );
    return null;
  }
}

function writeSavedApiKey(key: string): { encrypted: true } {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(
      "ระบบเข้ารหัสของ Windows (safeStorage) ไม่พร้อมใช้งาน ไม่สามารถบันทึก API Key แบบไม่เข้ารหัสได้"
    );
  }
  fs.writeFileSync(API_KEY_FILE, safeStorage.encryptString(key));
  return { encrypted: true };
}

function readEnvFileKey(): string | null {
  // Local development convenience only: never used by packaged builds or preview mode.
  if (app.isPackaged || !IS_DEV) return null;
  const envLocal = path.join(PROJECT_ROOT, ".env.local");
  if (!fs.existsSync(envLocal)) return null;
  const match = fs
    .readFileSync(envLocal, "utf-8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith("GEMINI_API_KEY="));
  const value = match?.slice("GEMINI_API_KEY=".length).trim();
  return value || null;
}

function resolveApiKey(): { key: string | null; source: KeySource } {
  const saved = readSavedApiKey();
  if (saved) return { key: saved, source: "saved" };
  if (process.env.GEMINI_API_KEY) return { key: process.env.GEMINI_API_KEY, source: "environment" };
  const fromFile = readEnvFileKey();
  if (fromFile) return { key: fromFile, source: "env-file" };
  return { key: null, source: "none" };
}

// ─── Multi-Provider Cloud API keys (stored in userData, encrypted with Windows DPAPI) ───
type CloudKeyProviderId = "openai" | "openrouter" | "groq" | "deepseek" | "anthropic" | "custom";

const CLOUD_KEY_PROVIDERS: readonly CloudKeyProviderId[] = [
  "openai",
  "openrouter",
  "groq",
  "deepseek",
  "anthropic",
  "custom",
];

const CLOUD_KEY_ENV_MAP: Record<CloudKeyProviderId, { kotoba: string; std: string }> = {
  openai: { kotoba: "KOTOBA_CLOUD_KEY_OPENAI", std: "OPENAI_API_KEY" },
  openrouter: { kotoba: "KOTOBA_CLOUD_KEY_OPENROUTER", std: "OPENROUTER_API_KEY" },
  groq: { kotoba: "KOTOBA_CLOUD_KEY_GROQ", std: "GROQ_API_KEY" },
  deepseek: { kotoba: "KOTOBA_CLOUD_KEY_DEEPSEEK", std: "DEEPSEEK_API_KEY" },
  anthropic: { kotoba: "KOTOBA_CLOUD_KEY_ANTHROPIC", std: "ANTHROPIC_API_KEY" },
  custom: { kotoba: "KOTOBA_CLOUD_KEY_CUSTOM", std: "CUSTOM_AI_API_KEY" },
};

function isCloudKeyProviderId(value: unknown): value is CloudKeyProviderId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CLOUD_KEY_ENV_MAP, value);
}

function readSavedCloudApiKeys(): Partial<Record<CloudKeyProviderId, string>> {
  try {
    if (!fs.existsSync(CLOUD_KEYS_FILE)) return {};
    if (!safeStorage.isEncryptionAvailable()) {
      console.error("[Kotoba] safeStorage encryption is unavailable; cannot read saved cloud API keys.");
      return {};
    }
    const buf = fs.readFileSync(CLOUD_KEYS_FILE);
    const decrypted = safeStorage.decryptString(buf);
    const parsed = JSON.parse(decrypted) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Partial<Record<CloudKeyProviderId, string>> = {};
    for (const id of CLOUD_KEY_PROVIDERS) {
      const val = (parsed as Record<string, unknown>)[id];
      if (typeof val === "string" && val.trim()) {
        out[id] = val.trim();
      }
    }
    return out;
  } catch (err) {
    console.error(
      "[Kotoba] Could not decrypt saved cloud API keys:",
      err instanceof Error ? err.message : "decrypt_error"
    );
    return {};
  }
}

function writeSavedCloudApiKeys(keys: Partial<Record<CloudKeyProviderId, string>>): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(
      "ระบบเข้ารหัสของ Windows (safeStorage) ไม่พร้อมใช้งาน ไม่สามารถบันทึก API Key แบบไม่เข้ารหัสได้"
    );
  }
  const clean: Partial<Record<CloudKeyProviderId, string>> = {};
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
  const encrypted = safeStorage.encryptString(JSON.stringify(clean));
  fs.writeFileSync(CLOUD_KEYS_FILE, encrypted);
}

function readEnvFileVar(varName: string): string | null {
  if (app.isPackaged || !IS_DEV) return null;
  const envLocal = path.join(PROJECT_ROOT, ".env.local");
  if (!fs.existsSync(envLocal)) return null;
  const prefix = `${varName}=`;
  const match = fs
    .readFileSync(envLocal, "utf-8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith(prefix));
  const value = match?.slice(prefix.length).trim();
  return value || null;
}

function resolveAllCloudApiKeys(): {
  keys: Record<CloudKeyProviderId, string | null>;
  statuses: Record<CloudKeyProviderId, { configured: boolean; source: KeySource }>;
} {
  const saved = readSavedCloudApiKeys();
  const keys = {} as Record<CloudKeyProviderId, string | null>;
  const statuses = {} as Record<CloudKeyProviderId, { configured: boolean; source: KeySource }>;

  for (const id of CLOUD_KEY_PROVIDERS) {
    const envNames = CLOUD_KEY_ENV_MAP[id];
    if (saved[id]) {
      keys[id] = saved[id]!;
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
const serverLogTail: string[] = [];
function logServer(chunk: string): void {
  for (const line of chunk.split(/\r?\n/)) {
    if (!line.trim()) continue;
    serverLogTail.push(line);
    if (serverLogTail.length > 80) serverLogTail.shift();
  }
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, "next-server.log"), chunk);
  } catch {
    /* ignore */
  }
}

// ─── Next.js production server (bundled standalone build) ────────────────────
function getServerEntry(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, "app-server", "server.js")
    : path.join(PROJECT_ROOT, ".next", "standalone", "server.js");
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net
      .createServer()
      .once("error", () => resolve(false))
      .once("listening", () => tester.close(() => resolve(true)))
      .listen(port, SERVER_HOST);
  });
}

async function waitForPortFree(port: number, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortFree(port)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return isPortFree(port);
}

function probe(url: string): Promise<boolean> {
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

async function waitForUrl(url: string, timeoutMs: number, isAlive: () => boolean = () => true) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (!isAlive()) throw new Error("Server process exited during startup");
    if (await probe(url)) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Server did not respond within ${Math.round(timeoutMs / 1000)}s (${url})`);
}

class PortInUseError extends Error {}

async function startNextServer(): Promise<void> {
  nextServerReady = false;
  if (IS_DEV) {
    // `npm run electron:dev` already runs `next dev -p 3399`
    await waitForUrl(NEXT_URL, 120_000);
    nextServerReady = true;
    return;
  }

  const entry = getServerEntry();
  if (!fs.existsSync(entry)) {
    throw new Error(
      `Bundled Next.js server not found:\n${entry}\n\n` +
        (app.isPackaged
          ? "The installation appears to be incomplete. Please reinstall Kotoba."
          : 'Run "npm run build" first (it creates .next/standalone).')
    );
  }

  if (!(await waitForPortFree(NEXT_PORT, 5_000))) {
    throw new PortInUseError(
      `Port ${NEXT_PORT} is already in use by another program.\n` +
        `พอร์ต ${NEXT_PORT} ถูกโปรแกรมอื่นใช้งานอยู่ กรุณาปิดโปรแกรมนั้นแล้วลองใหม่`
    );
  }

  const { key } = resolveApiKey();
  const { keys: cloudKeys } = resolveAllCloudApiKeys();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") env[k] = v;
  Object.assign(env, {
    PORT: String(NEXT_PORT),
    HOSTNAME: SERVER_HOST,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
  });
  delete env.ELECTRON_RUN_AS_NODE;
  if (key) env.GEMINI_API_KEY = key;
  else delete env.GEMINI_API_KEY;
  for (const id of CLOUD_KEY_PROVIDERS) {
    const envNames = CLOUD_KEY_ENV_MAP[id];
    const resolvedVal = cloudKeys[id];
    if (resolvedVal) env[envNames.kotoba] = resolvedVal;
    else delete env[envNames.kotoba];
  }

  logServer(`\n=== ${new Date().toISOString()} starting ${entry} ===\n`);
  serverStopping = false;
  const proc = utilityProcess.fork(entry, [], {
    cwd: path.dirname(entry),
    env,
    stdio: "pipe",
    serviceName: "Kotoba Next.js Server",
  });
  serverProc = proc;
  let alive = true;
  proc.stdout?.on("data", (d: Buffer) => logServer(d.toString()));
  proc.stderr?.on("data", (d: Buffer) => logServer(d.toString()));
  proc.on("exit", (code) => {
    alive = false;
    nextServerReady = false;
    logServer(`=== server exited with code ${code} ===\n`);
    if (serverProc === proc) serverProc = null;
    if (!serverStopping && !isQuitting) {
      console.error(`[Kotoba] Next.js server exited unexpectedly (code ${code})`);
    }
  });

  await waitForUrl(`http://${SERVER_HOST}:${NEXT_PORT}/`, 60_000, () => alive);
  nextServerReady = true;
}

async function ensureNextServerReady(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    const err = new Error("Aborted");
    err.name = "AbortError";
    throw err;
  }
  if (nextServerReady) return;
  await waitForUrl(`http://${SERVER_HOST}:${NEXT_PORT}/`, 30_000, () => !signal?.aborted && !isQuitting);
  if (signal?.aborted) {
    const err = new Error("Aborted");
    err.name = "AbortError";
    throw err;
  }
  nextServerReady = true;
}

function stopNextServer(): Promise<void> {
  nextServerReady = false;
  const proc = serverProc;
  if (!proc) return Promise.resolve();
  serverStopping = true;
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const done = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    proc.once("exit", done);
    proc.kill();
    timer = setTimeout(done, 3000);
  });
}

let serverRestartQueue: Promise<void> = Promise.resolve();

async function restartNextServer(): Promise<void> {
  if (IS_DEV) return;
  const run = serverRestartQueue.then(async () => {
    await stopNextServer();
    await waitForPortFree(NEXT_PORT, 5_000);
    await startNextServer();
  });
  serverRestartQueue = run.catch(() => {});
  return run;
}

// ─── Main Window ──────────────────────────────────────────────────────────────
const LOADING_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Kotoba</title>
<style>html,body{height:100%;margin:0;background:#0f172a;color:#cbd5e1;font-family:"Segoe UI",sans-serif;
display:flex;align-items:center;justify-content:center}.w{text-align:center}.k{font-size:56px;color:#fff}
.s{margin-top:12px;font-size:13px;opacity:.7}</style></head><body><div class="w"><div class="k">言葉</div>
<div class="s">Kotoba กำลังเริ่มต้น…</div></div></body></html>`;

function isAppUrl(url: string): boolean {
  if (url === NEXT_URL || url.startsWith(NEXT_URL + "/") || url.startsWith(NEXT_URL + "?")) {
    return true;
  }
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
      Number(parsed.port || 80) === NEXT_PORT
    );
  } catch {
    return false;
  }
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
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
    if (!params.isEditable && !params.selectionText) return;
    const template: Electron.MenuItemConstructorOptions[] = [];
    if (params.isEditable) {
      template.push(
        { label: "Cut", role: "cut", enabled: params.editFlags.canCut },
        { label: "Copy", role: "copy", enabled: params.editFlags.canCopy },
        { label: "Paste", role: "paste", enabled: params.editFlags.canPaste },
        { type: "separator" },
        { label: "Select All", role: "selectAll", enabled: params.editFlags.canSelectAll }
      );
    } else if (params.selectionText) {
      template.push({ label: "Copy", role: "copy" });
    }
    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup({ window: win });
    }
  });

  // Keep the window on the app; open external links in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url) && !isAppUrl(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!isAppUrl(url)) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });

  // Flush any queued route navigation (e.g. capture completed while mainWindow was still booting)
  win.webContents.on("did-finish-load", () => {
    if (!pendingMainNavigation) return;
    const loaded = win.webContents.getURL();
    if (!isAppUrl(loaded)) return;
    const targetRoute = pendingMainNavigation;
    pendingMainNavigation = null;
    if (new URL(loaded).pathname !== targetRoute) {
      win.webContents.send("navigate-to", targetRoute);
    }
  });

  win.on("close", (e) => {
    if (shortcutRecordingPaused) {
      shortcutRecordingPaused = false;
      registerShortcut();
    }
    if (!isQuitting && loadSettings().minimizeToTray) {
      e.preventDefault();
      win.hide();
    }
  });

  win.on("blur", () => {
    if (shortcutRecordingPaused) {
      shortcutRecordingPaused = false;
      registerShortcut();
    }
  });

  // Capture gaming mouse Back/Forward buttons (Mouse4/Mouse5) natively via app-command
  // while recording a new keybind (Chromium often swallows DOM mousedown for buttons 3 & 4).
  win.on("app-command", (e, cmd) => {
    if (shortcutRecordingPaused && (cmd === "browser-backward" || cmd === "browser-forward")) {
      e.preventDefault();
      const mouseToken = cmd === "browser-backward" ? "Mouse4" : "Mouse5";
      win.webContents.send("mouse-button-recorded", mouseToken);
    }
  });

  win.on("closed", () => {
    if (shortcutRecordingPaused) {
      shortcutRecordingPaused = false;
      registerShortcut();
    }
    if (mainWindow === win) mainWindow = null;
  });

  return win;
}

function showMainWindow(): void {
  if (!mainWindow) {
    const win = createMainWindow();
    win.loadURL(NEXT_URL);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function toggleMainWindow(): void {
  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    mainWindow.isVisible() &&
    !mainWindow.isMinimized() &&
    mainWindow.isFocused()
  ) {
    mainWindow.hide();
    return;
  }
  showMainWindow();
}

async function bootApp(): Promise<void> {
  for (;;) {
    try {
      await startNextServer();
      await mainWindow?.loadURL(NEXT_URL);
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[Kotoba] Startup failed:", message);
      if (process.argv.includes("--smoke-test") || process.env.KOTOBA_SMOKE_TEST === "1") {
        console.error("[Kotoba SmokeTest StartupFailure]", serverLogTail.slice(-15).join("\n"));
        await stopNextServer();
        cleanupSmokeProfile();
        app.exit(1);
        return;
      }
      const detail =
        err instanceof PortInUseError
          ? "Kotoba ต้องใช้พอร์ตนี้เพื่อให้ข้อมูลที่บันทึกไว้ยังคงอยู่ (Saved Text / Flashcards)."
          : serverLogTail.slice(-15).join("\n") || undefined;
      const { response } = await dialog.showMessageBox({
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
function formatShortcutForTray(acc: string): string {
  const trimmed = acc.trim();
  if (!trimmed) return "";
  return trimmed
    .split("+")
    .map((t) => {
      if (t === "CommandOrControl") return "Ctrl";
      if (t === "Mouse3") return "Mouse 3";
      if (t === "Mouse4") return "Mouse 4";
      if (t === "Mouse5") return "Mouse 5";
      return t;
    })
    .join("+");
}

function updateTrayMenu(): void {
  if (!tray) return;
  const settings = loadSettings();
  const captureLabel = formatShortcutForTray(settings.shortcut);
  const toggleLabel = formatShortcutForTray(settings.toggleWindowShortcut);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: toggleLabel ? `เปิดโปรแกรม (${toggleLabel})` : "เปิดโปรแกรม",
      click: () => showMainWindow(),
    },
    {
      label: captureLabel
        ? `จับข้อความจากหน้าจอ (${captureLabel})`
        : "จับข้อความจากหน้าจอ",
      click: () => triggerScreenCapture(),
    },
    {
      label: screenOverlayManager.getState().open
        ? "ปิด ScreenTranslator Overlay"
        : "เปิด ScreenTranslator Overlay",
      click: () => screenOverlayManager.toggle(),
    },
    {
      label: screenOcrWatchManager.getState().running
        ? "หยุด Auto-OCR หน้าจอ"
        : "เริ่ม Auto-OCR หน้าจอ (0 Token)",
      click: () => screenOcrWatchManager.toggle(),
    },
    ...(screenOcrWatchManager.getState().regions.length > 0
      ? [
          {
            label: screenOcrWatchManager.getState().framesVisible
              ? "ซ่อนกรอบ OCR"
              : "แสดงกรอบ OCR",
            click: () =>
              screenOcrWatchManager.setFramesVisible(
                !screenOcrWatchManager.getState().framesVisible
              ),
          },
        ]
      : []),
    ...(screenOverlayManager.getState().open && screenOverlayManager.getState().clickThrough
      ? [
          {
            label: "ปลดล็อก Overlay คลิกทะลุ",
            click: () => screenOverlayManager.setClickThrough(false),
          },
        ]
      : []),
    { type: "separator" },
    { label: "ออกจากโปรแกรม", click: () => quitApp() },
  ]);

  tray.setContextMenu(contextMenu);
  if (settings.shortcut && !shortcutRegistered) {
    tray.setToolTip(`Kotoba Translator — shortcut ${captureLabel} unavailable`);
  } else {
    tray.setToolTip("Kotoba Translator");
  }
}

function createTray(): void {
  const icon = fs.existsSync(ICON_PNG)
    ? nativeImage.createFromPath(ICON_PNG).resize({ width: 16, height: 16 })
    : nativeImage.createEmpty();

  tray = new Tray(icon);
  updateTrayMenu();
  tray.on("double-click", () => showMainWindow());
}

// ─── Global Shortcuts (Keyboard + Windows Gaming Mouse Hook) ──────────────────
let registeredShortcut: string | null = null;
let registeredToggleShortcut: string | null = null;

const mouseHookManager = new WindowsMouseHookManager((action) => {
  if (shortcutRecordingPaused) return;
  if (action === "capture") {
    triggerScreenCapture();
  } else if (action === "toggle") {
    toggleMainWindow();
  }
});

function unregisterManagedShortcuts(): void {
  mouseHookManager.stop();
  if (registeredShortcut) {
    try {
      globalShortcut.unregister(registeredShortcut);
    } catch {
      /* ignore */
    }
    registeredShortcut = null;
  }
  if (registeredToggleShortcut) {
    try {
      globalShortcut.unregister(registeredToggleShortcut);
    } catch {
      /* ignore */
    }
    registeredToggleShortcut = null;
  }
}

function registerShortcut(): void {
  unregisterManagedShortcuts();
  if (shortcutRecordingPaused) {
    return;
  }

  const settings = loadSettings();
  const captureAcc = settings.shortcut.trim();
  const toggleAcc = settings.toggleWindowShortcut.trim();
  const captureMouse = parseMouseShortcutSpec(captureAcc);
  const toggleMouse =
    captureAcc && toggleAcc.toLowerCase() === captureAcc.toLowerCase()
      ? null
      : parseMouseShortcutSpec(toggleAcc);

  let mouseHookActive = false;
  if (captureMouse || toggleMouse) {
    mouseHookActive = mouseHookManager.configure({
      capture: captureMouse,
      toggle: toggleMouse,
    });
  }

  if (!captureAcc) {
    shortcutRegistered = false;
  } else if (captureMouse) {
    shortcutRegistered = mouseHookActive;
    if (shortcutRegistered) {
      registeredShortcut = null;
    } else {
      console.warn(`[Kotoba] Could not register mouse shortcut: ${captureAcc}`);
    }
  } else if (isMouseShortcut(captureAcc)) {
    shortcutRegistered = false;
  } else {
    try {
      shortcutRegistered = globalShortcut.register(captureAcc, () => {
        triggerScreenCapture();
      });
    } catch (err) {
      console.error("[Kotoba] Invalid capture shortcut:", captureAcc, err);
      shortcutRegistered = false;
    }
    if (shortcutRegistered) {
      registeredShortcut = captureAcc;
    } else {
      console.warn(`[Kotoba] Could not register shortcut: ${captureAcc} (in use by another app?)`);
    }
  }

  if (!toggleAcc) {
    toggleShortcutRegistered = false;
  } else if (captureAcc && toggleAcc.toLowerCase() === captureAcc.toLowerCase()) {
    toggleShortcutRegistered = false;
  } else if (toggleMouse) {
    toggleShortcutRegistered = mouseHookActive;
    if (toggleShortcutRegistered) {
      registeredToggleShortcut = null;
    }
  } else {
    try {
      toggleShortcutRegistered = globalShortcut.register(toggleAcc, () => {
        toggleMainWindow();
      });
    } catch (err) {
      console.error("[Kotoba] Invalid toggle-window shortcut:", toggleAcc, err);
      toggleShortcutRegistered = false;
    }
    if (toggleShortcutRegistered) {
      registeredToggleShortcut = toggleAcc;
    } else {
      console.warn(
        `[Kotoba] Could not register toggle-window shortcut: ${toggleAcc} (in use by another app?)`
      );
    }
  }

  updateTrayMenu();
}

// ─── Screen Capture Overlay (Phase 1 Instant Overlay + Phase 2 OcrJob) ────────
const OVERLAY_PREWARM_DELAY_MS = 2_000;
const OVERLAY_IDLE_RECLAIM_MS = 10 * 60 * 1000; // 10 min idle → destroy hidden overlay to reclaim RAM
const OVERLAY_HIDE_SETTLE_MS = 40; // ~2 frames after overlay.hide() before desktopCapturer
const MAIN_HIDE_MIN_SETTLE_MS = 60; // guard if mouseup arrives < 60ms after non-blocking mainWindow.hide()
const MIN_SELECTION_DIP = 10;

const capturePerf = createCapturePerfRecorder(
  () => process.env.KOTOBA_PERF === "1" || !app.isPackaged
);
const perfMark = (name: string): void => capturePerf.mark(name);
const perfFlush = (label: string): void => capturePerf.flush(label);

function getWinOcrWorkerScriptPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, "ocr", "win-ocr-worker.ps1")
    : path.join(PROJECT_ROOT, "electron", "resources", "win-ocr-worker.ps1");
}

const winOcrWorker = createWindowsOcrWorkerManager({
  scriptPath: getWinOcrWorkerScriptPath(),
  tempDir: app.getPath("temp"),
});

function broadcastToAppWindows(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
  const subWin = screenOverlayManager.getWindow();
  if (subWin && !subWin.isDestroyed()) {
    subWin.webContents.send(channel, payload);
  }
}

const screenOverlayManager = createScreenOverlayManager({
  userDataDir: USER_DATA,
  preloadPath: path.join(__dirname, "preload.js"),
  nextUrl: NEXT_URL,
  isAppUrl: (url) => isAppUrl(url),
  onStateChanged: (state: ScreenOverlayState) => {
    broadcastToAppWindows("screen-overlay-state-changed", state);
    updateTrayMenu();
  },
  onClipboardText: (text: string) => {
    broadcastToAppWindows("screen-overlay-clipboard-text", text);
  },
  onOpenExternal: (url: string) => {
    void shell.openExternal(url);
  },
});

const roiCaptureWorker = createRoiCaptureWorker({
  tempDir: app.getPath("temp"),
});

const screenOcrWatchManager = createScreenOcrWatchManager({
  userDataDir: USER_DATA,
  preloadPath: path.join(__dirname, "preload.js"),
  nextUrl: NEXT_URL,
  isAppUrl: (url) => isAppUrl(url),
  roiCapture: roiCaptureWorker,
  recognizePng: async (pngBuffer, width, height, watchCfg, signal) => {
    const langTag = watchCfg.language === "English" ? "en-US" : "ja";

    if (watchCfg.ocrMode === "local-ocr") {
      const targetUrl = validateLocalOcrLoopbackUrl(watchCfg.localOcrUrl);
      const localRes = await fetch(targetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          image_base64: pngBuffer.toString("base64"),
          mime_type: "image/png",
          language: watchCfg.language,
        }),
        redirect: "error",
        signal,
      });
      if (!localRes.ok) {
        throw new Error(`Local OCR Server ตอบกลับผิดพลาด (HTTP ${localRes.status})`);
      }
      const rawText = await localRes.text();
      let extracted = rawText.trim();
      try {
        const parsed = JSON.parse(rawText) as Record<string, unknown>;
        if (typeof parsed.text === "string") extracted = parsed.text.trim();
        else if (typeof parsed.result === "string") extracted = parsed.result.trim();
        else if (typeof parsed.data === "string") extracted = parsed.data.trim();
      } catch {
        /* plain text response */
      }
      return { text: extracted, engine: "local-ocr" };
    }

    if (watchCfg.ocrMode === "gemini") {
      const res = await dispatchGeminiCrop(
        {
          buffer: pngBuffer,
          mimeType: "image/png",
          filename: "watch-roi.png",
        },
        signal
      );
      return { text: res.text || "", engine: "gemini" };
    }

    // Try Windows WinRT OCR (0 Token)
    const vertical = watchCfg.ocrMode === "auto" && isTallNarrowCrop(width, height);
    if (!vertical && winOcrWorker.isSupported()) {
      try {
        let cachedLangs = winOcrWorker.getCachedLanguages();
        if (cachedLangs === null) {
          const probed = await winOcrWorker.getLanguageStatus(true);
          cachedLangs = probed.checked && !probed.error ? probed.availableLanguages : [];
        }
        const decision = decideOcrRoute({
          platform: process.platform,
          ocrEngine: watchCfg.ocrMode === "windows" ? "windows" : "auto",
          defaultLanguage: watchCfg.language,
          cropWidth: width,
          cropHeight: height,
          availableLanguages: cachedLangs,
          workerAvailable: winOcrWorker.isSupported(),
        });
        if (decision.action === "run-windows") {
          const winRes = await winOcrWorker.recognize(
            pngBuffer,
            "png",
            decision.langTag || langTag,
            signal
          );
          if (winRes.text && winRes.text.trim().length > 0) {
            return { text: winRes.text.trim(), engine: "windows" };
          }
          if (watchCfg.ocrMode === "windows") {
            return { text: "", engine: "windows" };
          }
        } else if (decision.action === "error") {
          throw new Error(decision.message);
        }
      } catch (err) {
        if (watchCfg.ocrMode === "windows" || signal.aborted) {
          throw err;
        }
      }
    }

    if (watchCfg.ocrMode === "windows") {
      throw new Error("Windows OCR ไม่พร้อมใช้งาน กรุณาตรวจสอบชุดภาษาใน Windows Settings");
    }

    const gemRes = await dispatchGeminiCrop(
      {
        buffer: pngBuffer,
        mimeType: "image/png",
        filename: "watch-roi.png",
      },
      signal
    );
    return { text: gemRes.text || "", engine: "gemini" };
  },
  onStateChanged: (state: ScreenOcrWatchState) => {
    broadcastToAppWindows("screen-ocr-watch-state-changed", state);
    updateTrayMenu();
  },
  onOcrText: (event: ScreenOcrWatchTextEvent) => {
    broadcastToAppWindows("screen-ocr-watch-text", event);
  },
});

const activeWindowTracker = createActiveWindowTracker({
  pollMs: 1200,
  onActiveWindowChanged: (info: ActiveGameWindowInfo) => {
    broadcastToAppWindows("screen-active-window-changed", info);
  },
});

const hookBridgeManager = createHookBridgeManager({
  onStateChanged: (state: HookBridgeState) => {
    broadcastToAppWindows("screen-hook-state-changed", state);
  },
  onHookText: (event: HookBridgeTextEvent) => {
    broadcastToAppWindows("screen-hook-text", event);
  },
});

async function dispatchGeminiCrop(
  crop: { buffer: Buffer; mimeType: "image/png" | "image/jpeg"; filename: string },
  signal: AbortSignal
) {
  await ensureNextServerReady(signal);
  return dispatchOcrToLocalServer(`http://${SERVER_HOST}:${NEXT_PORT}/api/ocr`, crop, signal);
}

const ocrJobManager = createOcrJobManager({
  dispatch: async (crop, signal, options) => {
    const route: OcrCacheRoute = isTallNarrowCrop(crop.width, crop.height) ? "vertical" : "normal";
    const desktopSettings = loadSettings();
    const geminiLangKey = desktopSettings.defaultLanguage;

    const lookupCache = (
      engine: "windows" | "gemini",
      language: string,
      modelVersion: string
    ) => {
      if (options?.bypassCache || !crop.sha256) return null;
      const hit = ocrDiskCache.lookup({
        sha256: crop.sha256,
        width: crop.width,
        height: crop.height,
        engine,
        language,
        route,
        modelVersion,
      });
      if (!hit) return null;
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
        fromCache: true as const,
        cacheMatchType: hit.matchType,
      };
    };

    const storeCache = (
      text: string,
      engine: "windows" | "gemini",
      language: string,
      modelVersion: string,
      overwriteSameCrop = false
    ) => {
      if (signal.aborted || !text.trim() || !crop.sha256) return;
      ocrDiskCache.store(
        {
          sha256: crop.sha256,
          width: crop.width,
          height: crop.height,
          text: text.trim(),
          engine,
          language,
          route,
          modelVersion,
        },
        overwriteSameCrop ? { overwriteSameCrop: true } : undefined
      );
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
    const initialDecision = decideOcrRoute({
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
      if (cachedGem) return cachedGem;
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
    let decision: OcrRouteDecision = initialDecision;
    if (cachedLangs === null) {
      const probed = await winOcrWorker.getLanguageStatus(true);
      if (signal.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      cachedLangs = probed.checked && !probed.error ? probed.availableLanguages : [];
      decision = decideOcrRoute({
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
        if (cachedGem) return cachedGem;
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
    if (cachedWin) return cachedWin;

    // Attempt local Windows WinRT OCR (always prefer lossless 2x-upscaled PNG when prepared).
    const winBuffer = options?.localPngBuffer ?? crop.buffer;
    const winExt: "png" | "jpg" = options?.localPngBuffer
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
        throw new Error(
          "Windows OCR ไม่พบข้อความที่อ่านได้ในพื้นที่นี้ (สามารถกด 'อ่านใหม่ด้วย AI' หรือเปลี่ยนเป็นโหมด Auto)"
        );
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
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        throw err;
      }
      if (!decision.allowGeminiFallback) {
        throw err;
      }
      const fallbackReason =
        err instanceof Error && err.message === "WIN_OCR_TIMEOUT"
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
  onUpdate: (snapshot: OcrJobSnapshot) => {
    if (mainWindow && !mainWindow.isDestroyed() && isAppUrl(mainWindow.webContents.getURL())) {
      mainWindow.webContents.send("ocr-job-updated", snapshot);
    }
  },
  onPerfMark: perfMark,
  onPerfFlush: perfFlush,
});

function clearOverlayIdleTimer(): void {
  if (overlayIdleTimer) {
    clearTimeout(overlayIdleTimer);
    overlayIdleTimer = null;
  }
}

function scheduleOverlayIdleReclaim(): void {
  clearOverlayIdleTimer();
  if (isQuitting || !overlayWindow || overlayWindow.isDestroyed()) return;
  overlayIdleTimer = setTimeout(() => {
    overlayIdleTimer = null;
    if (captureInProgress || armedCapture) return;
    destroyOverlayWindow();
  }, OVERLAY_IDLE_RECLAIM_MS);
}

function destroyOverlayWindow(): void {
  clearOverlayIdleTimer();
  overlayCreatePromise = null;
  const win = overlayWindow;
  overlayWindow = null;
  if (win && !win.isDestroyed()) {
    win.destroy();
  }
}

function restoreAfterCapture(): void {
  captureInProgress = false;
  if (hiddenForCapture && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
    mainWindow.showInactive();
  }
  hiddenForCapture = false;
}

function notifyCaptureError(message: string): void {
  if (mainWindow && !mainWindow.isDestroyed() && isAppUrl(mainWindow.webContents.getURL())) {
    mainWindow.webContents.send("ocr-capture-error", message);
  } else {
    dialog.showErrorBox("Kotoba – Screen Capture", message);
  }
}

function handleOverlayGone(reason: "closed" | "crashed"): void {
  clearOverlayIdleTimer();
  overlayWindow = null;
  overlayCreatePromise = null;
  if (captureInProgress || armedCapture) {
    const prevArmed = armedCapture;
    armedCapture = null;
    if (prevArmed?.mode === "pin-ocr" && prevArmed.restoreFramesVisible) {
      screenOcrWatchManager.setFramesVisible(true);
    }
    restoreAfterCapture();
    perfFlush(reason);
  }
}

function ensureOverlayWindow(): Promise<BrowserWindow> {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    return Promise.resolve(overlayWindow);
  }
  if (overlayCreatePromise) {
    return overlayCreatePromise;
  }

  const primaryBounds = screen.getPrimaryDisplay().bounds;
  const creation = (async () => {
    const win = new BrowserWindow({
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

async function triggerScreenCapture(): Promise<void> {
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
      mainWindowHiddenAtMs = performance.now();
      mainWindow.hide();
    }
    perfMark("hide_done");

    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const win = await ensureOverlayWindow();
    perfMark("overlay_ready");

    if (win.isDestroyed()) {
      throw new Error("Overlay window is unavailable");
    }

    const token = crypto.randomUUID();
    armedCapture = {
      token,
      mode: "capture",
      displayId: display.id,
      displayBounds: { ...display.bounds },
      displayScale: display.scaleFactor || 1,
    };

    win.setBounds(display.bounds);
    win.setAlwaysOnTop(true, "screen-saver");
    win.webContents.send("overlay-arm", { token, mode: "capture" });
    win.show();
    win.focus();
    perfMark("overlay_shown");
  } catch (err) {
    console.error("[Kotoba] Screen capture error:", err);
    armedCapture = null;
    destroyOverlayWindow();
    restoreAfterCapture();
    perfFlush("error");
    notifyCaptureError(err instanceof Error ? err.message : String(err));
  }
}

async function triggerPinOcrRegionSelection(): Promise<boolean> {
  if (captureInProgress) {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.focus();
    }
    return false;
  }
  captureInProgress = true;
  hiddenForCapture = false;
  clearOverlayIdleTimer();

  const hadVisibleFrames = screenOcrWatchManager.getState().framesVisible;
  if (hadVisibleFrames) {
    screenOcrWatchManager.setFramesVisible(false);
  }

  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const win = await ensureOverlayWindow();
    if (win.isDestroyed()) {
      throw new Error("Overlay window is unavailable");
    }

    const token = crypto.randomUUID();
    armedCapture = {
      token,
      mode: "pin-ocr",
      displayId: display.id,
      displayBounds: { ...display.bounds },
      displayScale: display.scaleFactor || 1,
      restoreFramesVisible: hadVisibleFrames,
    };

    win.setBounds(display.bounds);
    win.setAlwaysOnTop(true, "screen-saver");
    win.webContents.send("overlay-arm", { token, mode: "pin-ocr" });
    win.show();
    win.focus();
    return true;
  } catch (err) {
    console.error("[Kotoba] Pin OCR region select error:", err);
    armedCapture = null;
    captureInProgress = false;
    if (hadVisibleFrames) {
      screenOcrWatchManager.setFramesVisible(true);
    }
    return false;
  }
}

/** Focus Kotoba and route the renderer to /ocr without losing navigation during startup. */
function deliverOcrRoute(): void {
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

interface PreparedOcrJobInput {
  ok: true;
  crop: {
    buffer: Buffer;
    mimeType: "image/png" | "image/jpeg";
    filename: string;
    width: number;
    height: number;
    capturedAt: number;
    sha256: string;
  };
  initialEngine: "windows" | "gemini";
  localPngBuffer?: Buffer;
}

type PrepareOcrResult =
  | PreparedOcrJobInput
  | { ok: false; blank: true; message: string }
  | { ok: false; blank: false; message: string };

/**
 * Shared OCR crop pipeline used by both desktop screen capture and Desktop image uploads:
 * 1) Original-pixel blank/flat guard
 * 2) Lossless Windows WinRT OCR candidate PNG (when engine !== "gemini")
 * 3) Clamped Gemini-ready PNG/JPEG crop + SHA-256 cache hash
 */
function prepareNativeImageForOcr(rawCroppedImage: Electron.NativeImage): PrepareOcrResult {
  if (rawCroppedImage.isEmpty()) {
    return { ok: false, blank: false, message: "ไม่สามารถอ่านข้อมูลรูปภาพได้" };
  }
  const croppedSize = rawCroppedImage.getSize();
  if (croppedSize.width <= 0 || croppedSize.height <= 0) {
    return { ok: false, blank: false, message: "ขนาดรูปภาพไม่ถูกต้อง" };
  }

  // Original-pixel blank/flat/gradient/border-only guard + conservative uniform-margin auto-trim
  let workingImage: Electron.NativeImage = rawCroppedImage;
  let workingSize = croppedSize;
  try {
    const rawBitmap = rawCroppedImage.toBitmap();
    const blankMetrics = detectBlankFromPixels(
      rawBitmap,
      "bgra",
      croppedSize.width,
      croppedSize.height
    );
    if (blankMetrics.isLikelyBlank) {
      return {
        ok: false,
        blank: true,
        message: "พื้นที่ที่เลือกไม่มีข้อความ (ภาพพื้นหลังเรียบ) กรุณาลากเลือกบริเวณที่มีตัวหนังสือ",
      };
    }

    const contentBox = computeContentBoundingBox(
      rawBitmap,
      "bgra",
      croppedSize.width,
      croppedSize.height
    );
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
  } catch {
    // Safe-default: never block capture if blank detection or auto-trim fails unexpectedly.
  }

  const desktopSettings = loadSettings();
  const useWindowsCandidate =
    process.platform === "win32" && desktopSettings.ocrEngine !== "gemini";

  // Prepare lossless (2x-upscaled for small text) PNG specifically for local Windows WinRT OCR
  // so JPEG ringing never degrades small Japanese punctuation (、, 。, ゛, ゜, ー).
  let localPngBuffer: Buffer | undefined;
  let winDims: ReturnType<typeof computeWindowsOcrDimensions> | null = null;
  if (useWindowsCandidate) {
    winDims = computeWindowsOcrDimensions(workingSize.width, workingSize.height);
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
  const clamped = computeClampedDimensions(
    workingSize.width,
    workingSize.height,
    CROP_MAX_LONGEST_EDGE_PX
  );
  const geminiImage = clamped.resized
    ? workingImage.resize({
        width: clamped.width,
        height: clamped.height,
        quality: "best",
      })
    : workingImage;

  const geminiPng =
    !clamped.resized && winDims && !winDims.resized && localPngBuffer
      ? localPngBuffer
      : geminiImage.toPNG();
  // Skip JPEG encoding completely when lossless PNG is already compact (<= 120 KB):
  // faster capture and zero chroma blur on small Japanese kana (っ/つ, ょ/よ).
  const geminiJpeg =
    geminiPng.length > CROP_LOSSLESS_PNG_MAX_BYTES
      ? geminiImage.toJPEG(CROP_JPEG_QUALITY)
      : Buffer.alloc(0);
  const encoded = chooseCropEncoding(geminiPng, geminiJpeg);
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

interface RawOverlayRegionPayload {
  token?: unknown;
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
}

async function handleRegionSelected(payload: RawOverlayRegionPayload): Promise<void> {
  const armed = armedCapture;
  if (!armed) return;
  if (
    !payload ||
    typeof payload !== "object" ||
    typeof payload.token !== "string" ||
    payload.token !== armed.token
  ) {
    return;
  }

  const { x, y, width, height } = payload;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return;
  }

  if (width < MIN_SELECTION_DIP || height < MIN_SELECTION_DIP) {
    return;
  }
  if (
    x >= armed.displayBounds.width ||
    y >= armed.displayBounds.height ||
    x + width <= 0 ||
    y + height <= 0
  ) {
    return;
  }

  armedCapture = null;
  perfMark("region_received");

  try {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.hide();
      scheduleOverlayIdleReclaim();
    }

    if (armed.mode === "pin-ocr") {
      captureInProgress = false;
      hiddenForCapture = false;
      const bounds = {
        x: Math.round(armed.displayBounds.x + x),
        y: Math.round(armed.displayBounds.y + y),
        width: Math.max(40, Math.round(width)),
        height: Math.max(24, Math.round(height)),
      };
      screenOverlayManager.open();
      screenOcrWatchManager.replaceRegionAtBounds(bounds, {
        autoStart: true,
        scanImmediately: true,
      });
      return;
    }

    // Wait for ~2 frames after overlay hide (and enforce >= 60ms after non-blocking mainWindow.hide).
    const mainHideRemaining =
      hiddenForCapture && mainWindowHiddenAtMs > 0
        ? Math.max(0, MAIN_HIDE_MIN_SETTLE_MS - (performance.now() - mainWindowHiddenAtMs))
        : 0;
    const settleWaitMs = Math.max(OVERLAY_HIDE_SETTLE_MS, Math.ceil(mainHideRemaining));
    if (settleWaitMs > 0) {
      await new Promise((r) => setTimeout(r, settleWaitMs));
    }

    const allDisplays = screen.getAllDisplays();
    const display = allDisplays.find((d) => d.id === armed.displayId);
    if (!display) {
      throw new Error("หน้าจอที่เลือกถูกถอดออกระหว่างจับภาพ กรุณาลองใหม่");
    }

    const scale = display.scaleFactor || armed.displayScale || 1;
    const sources = await desktopCapturer.getSources({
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

    const source = selectDisplaySource(
      sources,
      display.id,
      allDisplays.map((d) => d.id)
    );
    if (!source) {
      throw new Error("ไม่สามารถระบุหน้าจอที่ตรงกับตำแหน่งเมาส์ได้บนระบบหลายหน้าจอ");
    }
    if (source.thumbnail.isEmpty()) {
      throw new Error("Windows ไม่อนุญาตให้จับภาพหน้าจอ (empty screenshot)");
    }

    const imageSize = source.thumbnail.getSize();
    const cropRect = computeCropRect(
      { x, y, width, height },
      { width: display.bounds.width, height: display.bounds.height },
      imageSize
    );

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
    ocrJobManager.startJob(
      prepared.crop,
      prepared.initialEngine,
      prepared.localPngBuffer ? { localPngBuffer: prepared.localPngBuffer } : undefined
    );
    deliverOcrRoute();
  } catch (err) {
    console.error("[Kotoba] Screen capture error:", err);
    restoreAfterCapture();
    perfFlush("error");
    notifyCaptureError(err instanceof Error ? err.message : String(err));
  }
}

// ─── IPC Handlers ─────────────────────────────────────────────────────────────
function fromApp(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  const url = event.senderFrame?.url ?? "";
  return isAppUrl(url);
}

function fromOverlay(event: Electron.IpcMainEvent): boolean {
  return !!overlayWindow && event.sender === overlayWindow.webContents;
}

function getDesktopStatus() {
  const { source } = resolveApiKey();
  const { statuses: cloudKeyStatuses } = resolveAllCloudApiKeys();
  const settings = loadSettings();
  return {
    version: app.getVersion(),
    mode: APP_MODE,
    isPackaged: app.isPackaged,
    isDev: IS_DEV,
    isPreview: IS_PREVIEW,
    isPortable: IS_PORTABLE,
    userDataPath: USER_DATA,
    migrationStatus: MIGRATION_RESULT.status,
    shortcut: settings.shortcut,
    shortcutRegistered,
    shortcutStatuses: {
      captureScreen: {
        shortcut: settings.shortcut,
        registered: shortcutRegistered,
      },
      toggleWindow: {
        shortcut: settings.toggleWindowShortcut,
        registered: toggleShortcutRegistered,
      },
    },
    apiKeyConfigured: source !== "none",
    apiKeySource: source,
    apiKeyEncrypted: source === "saved" ? safeStorage.isEncryptionAvailable() : null,
    cloudKeyStatuses,
  };
}

function setupIPC(): void {
  // Overlay → Main: first paint after arm
  ipcMain.on("overlay-painted", (event, token: unknown) => {
    if (!fromOverlay(event)) return;
    if (typeof token !== "string" || !armedCapture || armedCapture.token !== token) return;
    perfMark("overlay_painted");
  });

  // Overlay → Main: region selected (DIP coordinates relative to overlay window)
  ipcMain.on("region-selected", (event, payload: RawOverlayRegionPayload) => {
    if (!fromOverlay(event)) return;
    void handleRegionSelected(payload);
  });

  // Overlay → Main: cancelled (hide, never destroy, so the window stays warm)
  ipcMain.on("overlay-cancel", (event, token?: unknown) => {
    if (!fromOverlay(event)) return;
    if (!armedCapture) return;
    if (typeof token === "string" && token !== armedCapture.token) return;
    const prevArmed = armedCapture;
    armedCapture = null;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.hide();
      scheduleOverlayIdleReclaim();
    }
    if (prevArmed?.mode === "pin-ocr" && prevArmed.restoreFramesVisible) {
      screenOcrWatchManager.setFramesVisible(true);
    }
    restoreAfterCapture();
    perfFlush("cancel");
  });

  // Renderer → Main: read current OCR job snapshot (never includes image bytes)
  ipcMain.handle("get-current-ocr-job", (event) => {
    if (!fromApp(event)) return null;
    return ocrJobManager.getCurrentSnapshot();
  });

  // Renderer → Main: cancel currently running OCR job
  ipcMain.handle("cancel-ocr-job", (event) => {
    if (!fromApp(event)) return null;
    return ocrJobManager.cancelCurrentJob();
  });

  // Renderer → Main: explicitly release retained crop bytes
  ipcMain.handle("clear-retained-ocr-crop", (event) => {
    if (!fromApp(event)) return;
    ocrJobManager.clearRetainedCrop();
  });

  // Renderer → Main: 1-click re-read the retained crop using Gemini AI Vision
  ipcMain.handle("reread-ocr-job", (event) => {
    if (!fromApp(event)) return null;
    return ocrJobManager.rereadWithGemini();
  });

  // Renderer → Main: route uploaded image files through Desktop ocrEngine (Windows OCR / Auto / Gemini) + ocrDiskCache
  ipcMain.handle("run-ocr-on-image-buffer", (event, rawBytes: unknown, mimeType: unknown) => {
    if (!fromApp(event)) {
      return { ok: false, error: "forbidden" };
    }
    if (typeof mimeType === "string" && mimeType.trim() && !ALLOWED_UPLOAD_OCR_MIMES.has(mimeType.trim().toLowerCase())) {
      return { ok: false, error: "รองรับเฉพาะไฟล์รูปภาพ JPG, JPEG, PNG และ WEBP เท่านั้น" };
    }

    let buffer: Buffer;
    if (Buffer.isBuffer(rawBytes)) {
      buffer = rawBytes;
    } else if (rawBytes instanceof Uint8Array) {
      buffer = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    } else if (rawBytes instanceof ArrayBuffer) {
      buffer = Buffer.from(rawBytes);
    } else {
      return { ok: false, error: "ข้อมูลรูปภาพไม่ถูกต้อง" };
    }

    if (buffer.byteLength === 0) {
      return { ok: false, error: "ไฟล์รูปภาพว่างเปล่า" };
    }
    if (buffer.byteLength > MAX_UPLOAD_OCR_BUFFER_BYTES) {
      return { ok: false, error: "ไฟล์รูปภาพมีขนาดใหญ่เกินไป (สูงสุด 8MB)" };
    }

    const decoded = nativeImage.createFromBuffer(buffer);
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

    const job = ocrJobManager.startJob(
      prepared.crop,
      prepared.initialEngine,
      prepared.localPngBuffer ? { localPngBuffer: prepared.localPngBuffer } : undefined
    );
    return { ok: true, job };
  });

  // Renderer → Main: clear only this app's own persistent OCR cache file (no paths/args accepted)
  ipcMain.handle("clear-ocr-cache", (event) => {
    if (!fromApp(event)) return { ok: false, error: "Unauthorized" };
    try {
      const ok = ocrDiskCache.clear();
      return ok ? { ok: true } : { ok: false, error: "ไม่สามารถล้างแคชภาพ OCR ได้" };
    } catch {
      return { ok: false, error: "ไม่สามารถล้างแคชภาพ OCR ได้" };
    }
  });

  // Renderer → Main: Windows WinRT OCR availability & installed language packs
  ipcMain.handle("get-windows-ocr-status", async (event) => {
    if (!fromApp(event)) return null;
    return winOcrWorker.getLanguageStatus(true);
  });

  // Renderer → Main: allowlisted OCR render perf marks
  ipcMain.on("ocr-perf-event", (event, markName: unknown) => {
    if (!fromApp(event)) return;
    if (markName === "renderer_attached") {
      perfMark("renderer_attached");
    } else if (markName === "result_shown") {
      perfMark("result_shown");
      perfFlush("capture");
    }
  });

  ipcMain.handle("copy-to-clipboard", (event, text: string) => {
    if (!fromApp(event) || typeof text !== "string") return false;
    screenOverlayManager.markInternalClipboardWrite(text);
    clipboard.writeText(text);
    return true;
  });

  // ── ScreenTranslator Floating Overlay & Clipboard Auto-Monitor IPC ────────
  ipcMain.handle("screen-overlay-open", (event) => {
    if (!fromApp(event)) return null;
    return screenOverlayManager.open();
  });

  ipcMain.handle("screen-overlay-close", (event) => {
    if (!fromApp(event)) return null;
    return screenOverlayManager.close();
  });

  ipcMain.handle("screen-overlay-toggle", (event) => {
    if (!fromApp(event)) return null;
    return screenOverlayManager.toggle();
  });

  ipcMain.handle("screen-overlay-get-state", (event) => {
    if (!fromApp(event)) return null;
    return screenOverlayManager.getState();
  });

  ipcMain.handle("screen-overlay-set-click-through", (event, locked: unknown) => {
    if (!fromApp(event)) return null;
    return screenOverlayManager.setClickThrough(Boolean(locked));
  });

  ipcMain.handle("screen-overlay-set-clipboard-watch", (event, enabled: unknown) => {
    if (!fromApp(event)) return null;
    return screenOverlayManager.setClipboardWatch(Boolean(enabled));
  });

  ipcMain.handle("screen-overlay-reset-bounds", (event) => {
    if (!fromApp(event)) return null;
    return screenOverlayManager.resetBounds();
  });

  ipcMain.handle("focus-screen-translator", (event) => {
    if (!fromApp(event)) return;
    showMainWindow();
    mainWindow?.webContents.send("navigate-to", "/screen-translator");
  });

  // ── ScreenTranslator Phase 2: Pinned OCR Auto-Watch IPC ───────────────────
  ipcMain.handle("screen-ocr-watch-get-state", (event) => {
    if (!fromApp(event)) return null;
    return screenOcrWatchManager.getState();
  });

  ipcMain.handle("screen-ocr-watch-start", (event) => {
    if (!fromApp(event)) return null;
    return screenOcrWatchManager.start();
  });

  ipcMain.handle("screen-ocr-watch-stop", (event) => {
    if (!fromApp(event)) return null;
    return screenOcrWatchManager.stop();
  });

  ipcMain.handle("screen-ocr-watch-toggle", (event) => {
    if (!fromApp(event)) return null;
    return screenOcrWatchManager.toggle();
  });

  ipcMain.handle("screen-ocr-watch-scan-now", async (event) => {
    if (!fromApp(event)) return null;
    return screenOcrWatchManager.scanNow();
  });

  ipcMain.handle("screen-ocr-watch-add-region", (event, label?: unknown) => {
    if (!fromApp(event)) return null;
    return screenOcrWatchManager.addRegion(typeof label === "string" ? label : undefined);
  });

  ipcMain.handle("screen-ocr-watch-replace-region", (event, label?: unknown) => {
    if (!fromApp(event)) return null;
    return screenOcrWatchManager.replaceRegion(typeof label === "string" ? label : undefined);
  });

  ipcMain.handle("screen-ocr-watch-select-region", async (event) => {
    if (!fromApp(event)) return false;
    return triggerPinOcrRegionSelection();
  });

  ipcMain.handle("screen-ocr-watch-remove-region", (event, id: unknown) => {
    if (!fromApp(event) || typeof id !== "string") return null;
    return screenOcrWatchManager.removeRegion(id);
  });

  ipcMain.handle("screen-ocr-watch-toggle-region", (event, id: unknown, enabled: unknown) => {
    if (!fromApp(event) || typeof id !== "string") return null;
    return screenOcrWatchManager.toggleRegionEnabled(id, Boolean(enabled));
  });

  ipcMain.handle("screen-ocr-watch-set-frames-visible", (event, visible: unknown) => {
    if (!fromApp(event)) return null;
    return screenOcrWatchManager.setFramesVisible(Boolean(visible));
  });

  ipcMain.handle("screen-ocr-watch-update-config", (event, patch: unknown) => {
    if (!fromApp(event) || !patch || typeof patch !== "object") return null;
    return screenOcrWatchManager.updateConfig(patch as Partial<ScreenOcrWatchConfig>);
  });

  ipcMain.handle("screen-ocr-watch-set-regions", (event, nextRegions: unknown) => {
    if (!fromApp(event) || !Array.isArray(nextRegions)) return null;
    return screenOcrWatchManager.setRegions(nextRegions as PinnedOcrRegion[]);
  });

  ipcMain.handle("screen-ocr-watch-get-latest-snapshot", (event) => {
    if (!fromApp(event)) return null;
    return screenOcrWatchManager.getLatestSnapshot();
  });

  // ── ScreenTranslator Phase 3: Active Game Window (.exe) Tracker IPC ───────
  ipcMain.handle("screen-active-window-set-enabled", (event, enabled: unknown) => {
    if (!fromApp(event)) return false;
    return activeWindowTracker.setEnabled(Boolean(enabled));
  });

  ipcMain.handle("screen-active-window-get-last", (event) => {
    if (!fromApp(event)) return null;
    return activeWindowTracker.getLastDetected();
  });

  // ── ScreenTranslator Phase 5: Game Text Hook Bridge IPC ───────────────────
  ipcMain.handle("screen-hook-get-state", (event) => {
    if (!fromApp(event)) return null;
    return hookBridgeManager.getState();
  });

  ipcMain.handle("screen-hook-start-server", async (event, port?: unknown) => {
    if (!fromApp(event)) return null;
    try {
      return await hookBridgeManager.startServer(typeof port === "number" ? port : undefined);
    } catch (err) {
      return {
        ...hookBridgeManager.getState(),
        lastError: err instanceof Error ? err.message : "เปิด Hook Server ไม่สำเร็จ",
      };
    }
  });

  ipcMain.handle("screen-hook-stop-server", async (event) => {
    if (!fromApp(event)) return null;
    return hookBridgeManager.stopServer();
  });

  ipcMain.handle("screen-hook-connect-client", (event, wsUrl?: unknown) => {
    if (!fromApp(event)) return null;
    try {
      return hookBridgeManager.connectClient(typeof wsUrl === "string" ? wsUrl : undefined);
    } catch (err) {
      return {
        ...hookBridgeManager.getState(),
        lastError: err instanceof Error ? err.message : "เชื่อมต่อ WebSocket Hook ไม่สำเร็จ",
      };
    }
  });

  ipcMain.handle("screen-hook-disconnect-client", (event) => {
    if (!fromApp(event)) return null;
    return hookBridgeManager.disconnectClient();
  });

  ipcMain.handle("screen-hook-select-threads", (event, threadIds: unknown) => {
    if (!fromApp(event) || !Array.isArray(threadIds)) return null;
    return hookBridgeManager.setSelectedThreads(threadIds as string[]);
  });

  ipcMain.handle("screen-hook-clear-threads", (event) => {
    if (!fromApp(event)) return null;
    return hookBridgeManager.clearThreads();
  });

  ipcMain.handle("screen-hook-update-config", (event, patch: unknown) => {
    if (!fromApp(event) || !patch || typeof patch !== "object") return null;
    return hookBridgeManager.updateConfig(patch as Partial<HookBridgeConfig>);
  });

  ipcMain.handle("screen-hook-inject-test", (event, text: unknown) => {
    if (!fromApp(event) || typeof text !== "string") return null;
    return hookBridgeManager.injectTestText(text);
  });

  ipcMain.handle("get-settings", (event) => {
    if (!fromApp(event)) return null;
    return loadSettings();
  });

  ipcMain.handle("save-settings", (event, settings: Partial<AppSettings>) => {
    if (!fromApp(event) || !settings || typeof settings !== "object") return false;
    const clean: Partial<AppSettings> = {};
    if (typeof settings.shortcut === "string") clean.shortcut = settings.shortcut.trim();
    if (typeof settings.toggleWindowShortcut === "string") {
      clean.toggleWindowShortcut = settings.toggleWindowShortcut.trim();
    }
    if (typeof settings.startWithWindows === "boolean") clean.startWithWindows = settings.startWithWindows;
    if (typeof settings.minimizeToTray === "boolean") clean.minimizeToTray = settings.minimizeToTray;
    if (
      settings.ocrEngine === "auto" ||
      settings.ocrEngine === "windows" ||
      settings.ocrEngine === "gemini"
    ) {
      clean.ocrEngine = settings.ocrEngine;
    }
    if (settings.defaultLanguage === "Japanese" || settings.defaultLanguage === "English") {
      clean.defaultLanguage = settings.defaultLanguage;
    }
    saveSettings(clean);
    if (clean.shortcut !== undefined || clean.toggleWindowShortcut !== undefined) {
      registerShortcut();
    }
    if (typeof clean.startWithWindows === "boolean") {
      app.setLoginItemSettings({
        openAtLogin: clean.startWithWindows,
        path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
      });
    }
    return true;
  });

  ipcMain.handle("set-shortcut-recording", (event, paused: unknown) => {
    if (!fromApp(event)) return false;
    const nextPaused = Boolean(paused);
    shortcutRecordingPaused = nextPaused;
    if (nextPaused) {
      unregisterManagedShortcuts();
    } else {
      registerShortcut();
    }
    return true;
  });

  ipcMain.handle("update-global-keybind", (event, actionId: unknown, accelerator: unknown) => {
    if (!fromApp(event)) return { ok: false, registered: false, error: "forbidden" };
    if (actionId !== "captureScreen" && actionId !== "toggleWindow") {
      return { ok: false, registered: false, error: "คำสั่งคีย์ลัดไม่ถูกต้อง" };
    }
    if (typeof accelerator !== "string" || accelerator.length > 64) {
      return { ok: false, registered: false, error: "รูปแบบคีย์ลัดไม่ถูกต้อง" };
    }
    const cleanAcc = accelerator.trim();
    const patch: Partial<AppSettings> =
      actionId === "captureScreen"
        ? { shortcut: cleanAcc }
        : { toggleWindowShortcut: cleanAcc };

    try {
      shortcutRecordingPaused = false;
      saveSettings(patch);
      registerShortcut();
      const registered =
        actionId === "captureScreen" ? shortcutRegistered : toggleShortcutRegistered;
      return {
        ok: true,
        registered,
        status: getDesktopStatus(),
        ...(cleanAcc && !registered
          ? {
              error:
                "บันทึกคีย์ลัดแล้ว แต่ไม่สามารถลงทะเบียนกับ Windows ได้ (อาจซ้ำกับโปรแกรมอื่นหรือรูปแบบไม่รองรับ)",
            }
          : {}),
      };
    } catch (err) {
      return {
        ok: false,
        registered: false,
        status: getDesktopStatus(),
        error: err instanceof Error ? err.message : "บันทึกคีย์ลัดไม่สำเร็จ",
      };
    }
  });

  ipcMain.handle("open-external", (event, url: string) => {
    if (!fromApp(event) || typeof url !== "string" || !/^https?:\/\//.test(url)) return;
    shell.openExternal(url);
  });

  ipcMain.handle("trigger-capture", (event) => {
    if (!fromApp(event)) return;
    triggerScreenCapture();
  });

  ipcMain.handle("get-platform", () => process.platform);

  ipcMain.handle("get-app-version", () => app.getVersion());

  ipcMain.handle("navigate-to", (event, routePath: string) => {
    if (!fromApp(event) || typeof routePath !== "string") return;
    if (!routePath.startsWith("/") || routePath.startsWith("//")) return;
    mainWindow?.webContents.send("navigate-to", routePath);
  });

  // ── Desktop status / API key management (key never sent back to renderer) ──
  ipcMain.handle("get-desktop-status", (event) => (fromApp(event) ? getDesktopStatus() : null));

  // Read-only coarse host hardware metrics for the Local AI 3-tier advisory modal
  // (never exposes hostnames, usernames, CPU/GPU serials, or other identifiers).
  ipcMain.handle("get-system-hardware-info", (event) => {
    if (!fromApp(event)) return null;
    const totalRamGb = Math.max(1, Math.round(os.totalmem() / 1024 ** 3));
    const cpuCores = Math.max(1, os.cpus().length);
    return {
      totalRamGb,
      cpuCores,
      platform: process.platform,
    };
  });

  ipcMain.handle("set-gemini-api-key", async (event, key: string) => {
    if (!fromApp(event)) return { ok: false, error: "forbidden" };
    const trimmed =
      typeof key === "string"
        ? key.replace(/[\u200B-\u200D\uFEFF]/g, "").trim()
        : "";
    if (!trimmed || trimmed.length > 256 || /[\s\u0000-\u001F\u007F]/.test(trimmed)) {
      return { ok: false, error: "API key ไม่ถูกต้อง" };
    }
    try {
      writeSavedApiKey(trimmed);
      await restartNextServer();
      return { ok: true, status: getDesktopStatus() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("clear-gemini-api-key", async (event) => {
    if (!fromApp(event)) return { ok: false, error: "forbidden" };
    try {
      fs.rmSync(API_KEY_FILE, { force: true });
      await restartNextServer();
      return { ok: true, status: getDesktopStatus() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("set-cloud-api-key", async (event, provider: unknown, key: unknown) => {
    if (!fromApp(event)) return { ok: false, error: "forbidden" };
    if (!isCloudKeyProviderId(provider)) {
      return { ok: false, error: "ผู้ให้บริการ AI ไม่ถูกต้อง" };
    }
    const trimmed =
      typeof key === "string"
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
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("clear-cloud-api-key", async (event, provider: unknown) => {
    if (!fromApp(event)) return { ok: false, error: "forbidden" };
    if (!isCloudKeyProviderId(provider)) {
      return { ok: false, error: "ผู้ให้บริการ AI ไม่ถูกต้อง" };
    }
    try {
      const current = readSavedCloudApiKeys();
      delete current[provider];
      writeSavedCloudApiKeys(current);
      await restartNextServer();
      return { ok: true, status: getDesktopStatus() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("open-user-data-folder", (event) => {
    if (!fromApp(event)) return;
    shell.openPath(USER_DATA);
  });
}

// ─── App Quit ─────────────────────────────────────────────────────────────────
function cleanupSmokeProfile(): void {
  if (!USER_DATA_CONFIG.isTemporarySmokeProfile) return;
  // When launched via scripts/launch-electron-sanitized.cjs, the parent launcher
  // performs authoritative post-exit cleanup after all Windows file handles close.
  if (USER_DATA_CONFIG.managedExternallyByLauncher) return;
  if (!fs.existsSync(USER_DATA)) return;

  if (!isSafeTemporarySmokeProfilePath(USER_DATA, os.tmpdir(), USER_DATA_CONFIG.reservedDirs)) {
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
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code) : "UNKNOWN";
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(
      `[Kotoba] Smoke profile cleanup could not remove ${USER_DATA} during in-process shutdown (${code}: ${msg}). Use scripts/launch-electron-sanitized.cjs for post-exit Windows cleanup.`
    );
  }
}

function quitApp(): void {
  isQuitting = true;
  app.quit();
}

// ─── App Lifecycle ────────────────────────────────────────────────────────────
if (gotLock) {
  app.on("second-instance", () => showMainWindow());

  app.whenReady().then(async () => {
    app.setAppUserModelId("com.kotoba.translator");
    console.log(`[Kotoba] mode=${APP_MODE}, version=${app.getVersion()}, userData=${USER_DATA}`);

    setupIPC();
    createMainWindow();
    createTray();
    registerShortcut();
    await bootApp();

    if (IS_SMOKE_TEST) {
      try {
        const loadedUrl = mainWindow?.webContents.getURL();
        const title = mainWindow?.webContents.getTitle();
        const bridgeOk = await mainWindow?.webContents.executeJavaScript(
          "Boolean(window.electronAPI && window.electronAPI.isElectron)"
        );
        const bridgeVersion = await mainWindow?.webContents.executeJavaScript(
          "window.electronAPI && window.electronAPI.getAppVersion ? window.electronAPI.getAppVersion() : null"
        );
        const apiStatus = await mainWindow?.webContents.executeJavaScript(
          "fetch('/api/status').then(r => r.json())"
        );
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
      } catch (err) {
        console.error("[Kotoba SmokeTest Error]", err);
      } finally {
        await stopNextServer();
        quitApp();
      }
      return;
    }

    app.on("activate", () => showMainWindow());

    // Pre-warm hidden overlay ~2s after startup finishes (never blocks boot).
    if (!IS_SMOKE_TEST && !isQuitting) {
      overlayPrewarmTimer = setTimeout(() => {
        overlayPrewarmTimer = null;
        if (isQuitting || overlayWindow) return;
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

  app.on("window-all-closed", () => {
    // With "minimize to tray" the main window only hides, so this fires only on real close.
    if (process.platform !== "darwin") quitApp();
  });

  app.on("before-quit", () => {
    isQuitting = true;
    if (overlayPrewarmTimer) {
      clearTimeout(overlayPrewarmTimer);
      overlayPrewarmTimer = null;
    }
    destroyOverlayWindow();
    screenOverlayManager.dispose();
    screenOcrWatchManager.dispose();
    activeWindowTracker.dispose();
    hookBridgeManager.dispose();
    roiCaptureWorker.dispose();
    ocrJobManager.dispose();
    winOcrWorker.dispose();
    try {
      session.defaultSession.flushStorageData(); // make sure localStorage is on disk
    } catch {
      /* ignore */
    }
    mouseHookManager.stop();
    globalShortcut.unregisterAll();
    serverStopping = true;
    serverProc?.kill();
  });

  app.on("will-quit", () => {
    mouseHookManager.stop();
    globalShortcut.unregisterAll();
    tray?.destroy();
    tray = null;
    cleanupSmokeProfile();
  });
}
