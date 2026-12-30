import { BrowserWindow, clipboard, screen } from "electron";
import * as fs from "fs";
import * as path from "path";

export interface ScreenOverlayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenOverlayState {
  open: boolean;
  clickThrough: boolean;
  clipboardWatch: boolean;
}

export interface ScreenOverlayManagerDeps {
  userDataDir: string;
  preloadPath: string;
  nextUrl: string;
  isAppUrl: (url: string) => boolean;
  onStateChanged: (state: ScreenOverlayState) => void;
  onClipboardText: (text: string) => void;
  onOpenExternal?: (url: string) => void;
}

export interface ScreenOverlayManager {
  open: () => ScreenOverlayState;
  close: () => ScreenOverlayState;
  toggle: () => ScreenOverlayState;
  getState: () => ScreenOverlayState;
  setClickThrough: (locked: boolean) => ScreenOverlayState;
  setClipboardWatch: (enabled: boolean) => ScreenOverlayState;
  markInternalClipboardWrite: (text: string) => void;
  resetBounds: () => ScreenOverlayState;
  getWindow: () => BrowserWindow | null;
  dispose: () => void;
}

const DEFAULT_WIDTH = 760;
const DEFAULT_HEIGHT = 190;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 115;
const CLIPBOARD_POLL_MS = 280;
const BOUNDS_SAVE_DEBOUNCE_MS = 350;

export function computeDefaultOverlayBounds(workArea: {
  x: number;
  y: number;
  width: number;
  height: number;
}): ScreenOverlayBounds {
  const width = Math.min(DEFAULT_WIDTH, Math.max(MIN_WIDTH, Math.round(workArea.width * 0.62)));
  const height = Math.min(DEFAULT_HEIGHT, Math.max(MIN_HEIGHT, Math.round(workArea.height * 0.24)));
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const y = Math.round(workArea.y + workArea.height - height - 48);
  return { x, y, width, height };
}

export function isBoundsVisibleOnAnyDisplay(
  bounds: ScreenOverlayBounds,
  displays: ReadonlyArray<{ workArea: { x: number; y: number; width: number; height: number } }>
): boolean {
  if (
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height) ||
    bounds.width < MIN_WIDTH ||
    bounds.height < MIN_HEIGHT
  ) {
    return false;
  }
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  return displays.some((d) => {
    const wa = d.workArea;
    return cx >= wa.x && cx <= wa.x + wa.width && cy >= wa.y && cy <= wa.y + wa.height;
  });
}

export function createScreenOverlayManager(
  deps: ScreenOverlayManagerDeps
): ScreenOverlayManager {
  const boundsFile = path.join(deps.userDataDir, "screen-overlay-bounds.json");

  let win: BrowserWindow | null = null;
  let clickThrough = false;
  let clipboardWatch = false;
  let clipboardTimer: ReturnType<typeof setInterval> | null = null;
  let boundsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSeenClipboard = "";
  let ignoredInternalClipboard = "";
  let disposed = false;

  function getState(): ScreenOverlayState {
    return {
      open: Boolean(win && !win.isDestroyed() && win.isVisible()),
      clickThrough,
      clipboardWatch,
    };
  }

  function emitState(): void {
    if (disposed) return;
    deps.onStateChanged(getState());
  }

  function loadBounds(): ScreenOverlayBounds {
    const primary = screen.getPrimaryDisplay();
    const fallback = computeDefaultOverlayBounds(primary.workArea);
    try {
      if (!fs.existsSync(boundsFile)) return fallback;
      const raw = JSON.parse(fs.readFileSync(boundsFile, "utf-8")) as Partial<ScreenOverlayBounds>;
      const candidate: ScreenOverlayBounds = {
        x: Number(raw.x),
        y: Number(raw.y),
        width: Number(raw.width),
        height: Number(raw.height),
      };
      if (isBoundsVisibleOnAnyDisplay(candidate, screen.getAllDisplays())) {
        return candidate;
      }
    } catch {
      /* fallback to default centered subtitle position */
    }
    return fallback;
  }

  function scheduleSaveBounds(): void {
    if (!win || win.isDestroyed()) return;
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(() => {
      boundsSaveTimer = null;
      if (!win || win.isDestroyed()) return;
      try {
        const b = win.getBounds();
        fs.writeFileSync(boundsFile, JSON.stringify(b), "utf-8");
      } catch {
        /* ignore non-fatal bounds save failure */
      }
    }, BOUNDS_SAVE_DEBOUNCE_MS);
  }

  function applyClickThroughToWindow(): void {
    if (!win || win.isDestroyed()) return;
    if (clickThrough) {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(false);
    }
  }

  async function readClipboardTextSafe(): Promise<string> {
    try {
      const value = await Promise.resolve(clipboard.readText());
      return typeof value === "string" ? value : "";
    } catch {
      return "";
    }
  }

  function startClipboardTimer(): void {
    if (clipboardTimer || disposed) return;
    let pollInFlight = false;
    void readClipboardTextSafe().then((initial) => {
      lastSeenClipboard = initial;
    });
    clipboardTimer = setInterval(() => {
      if (disposed || !clipboardWatch || pollInFlight) return;
      pollInFlight = true;
      void readClipboardTextSafe()
        .then((current) => {
          if (disposed || !clipboardWatch) return;
          if (!current || current === lastSeenClipboard) return;
          lastSeenClipboard = current;
          if (ignoredInternalClipboard && current === ignoredInternalClipboard) {
            ignoredInternalClipboard = "";
            return;
          }
          const trimmed = current.trim();
          if (!trimmed) return;
          deps.onClipboardText(trimmed);
        })
        .finally(() => {
          pollInFlight = false;
        });
    }, CLIPBOARD_POLL_MS);
  }

  function stopClipboardTimer(): void {
    if (clipboardTimer) {
      clearInterval(clipboardTimer);
      clipboardTimer = null;
    }
  }

  function open(): ScreenOverlayState {
    if (disposed) return getState();

    if (win && !win.isDestroyed()) {
      win.showInactive();
      win.setAlwaysOnTop(true, "screen-saver");
      applyClickThroughToWindow();
      emitState();
      return getState();
    }

    const bounds = loadBounds();
    const overlay = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      resizable: true,
      show: false,
      webPreferences: {
        preload: deps.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    overlay.setAlwaysOnTop(true, "screen-saver");
    overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // Prevent Auto-OCR from ever capturing the floating translation overlay itself!
    try {
      overlay.setContentProtection(true);
    } catch {
      /* ignore on unsupported platforms */
    }

    overlay.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) deps.onOpenExternal?.(url);
      return { action: "deny" };
    });
    overlay.webContents.on("will-navigate", (event, url) => {
      if (!deps.isAppUrl(url)) {
        event.preventDefault();
      }
    });

    overlay.on("move", () => scheduleSaveBounds());
    overlay.on("resize", () => scheduleSaveBounds());
    overlay.on("closed", () => {
      if (win === overlay) {
        win = null;
        emitState();
      }
    });

    win = overlay;
    applyClickThroughToWindow();

    void overlay.loadURL(`${deps.nextUrl}/overlay`).catch((err) => {
      console.error("[Kotoba] Failed to load ScreenTranslator overlay:", err);
    });

    overlay.once("ready-to-show", () => {
      if (!overlay.isDestroyed() && win === overlay) {
        overlay.showInactive();
        overlay.setAlwaysOnTop(true, "screen-saver");
        applyClickThroughToWindow();
        emitState();
      }
    });

    emitState();
    return getState();
  }

  function close(): ScreenOverlayState {
    if (win && !win.isDestroyed()) {
      win.close();
      win = null;
    }
    emitState();
    return getState();
  }

  function toggle(): ScreenOverlayState {
    if (win && !win.isDestroyed() && win.isVisible()) {
      return close();
    }
    return open();
  }

  function setClickThrough(locked: boolean): ScreenOverlayState {
    clickThrough = Boolean(locked);
    applyClickThroughToWindow();
    emitState();
    return getState();
  }

  function setClipboardWatch(enabled: boolean): ScreenOverlayState {
    clipboardWatch = Boolean(enabled);
    if (clipboardWatch) {
      startClipboardTimer();
    } else {
      stopClipboardTimer();
    }
    emitState();
    return getState();
  }

  function markInternalClipboardWrite(text: string): void {
    ignoredInternalClipboard = text;
    lastSeenClipboard = text;
  }

  function resetBounds(): ScreenOverlayState {
    const defaults = computeDefaultOverlayBounds(screen.getPrimaryDisplay().workArea);
    try {
      fs.rmSync(boundsFile, { force: true });
    } catch {
      /* ignore */
    }
    if (win && !win.isDestroyed()) {
      win.setBounds(defaults);
    }
    return getState();
  }

  function getWindow(): BrowserWindow | null {
    return win && !win.isDestroyed() ? win : null;
  }

  function dispose(): void {
    disposed = true;
    stopClipboardTimer();
    if (boundsSaveTimer) {
      clearTimeout(boundsSaveTimer);
      boundsSaveTimer = null;
    }
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
    win = null;
  }

  return {
    open,
    close,
    toggle,
    getState,
    setClickThrough,
    setClipboardWatch,
    markInternalClipboardWrite,
    resetBounds,
    getWindow,
    dispose,
  };
}
