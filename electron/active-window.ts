import * as childProcess from "child_process";

/**
 * Lightweight zero-dependency Windows Foreground Process (.exe) Tracker
 * for Per-Game Auto-Detect Profiles in ScreenTranslator Phase 3.
 *
 * - Runs a single hidden C# Win32 `GetForegroundWindow` loop ONLY while enabled (~0% CPU).
 * - Automatically ignores Kotoba itself and Windows shell processes (`explorer.exe`, etc.)
 *   so Alt+Tabbing back to Kotoba never clears or breaks the active game profile.
 * - Remembers the latest non-ignored game window so the user can 1-click save a profile for it.
 */

export interface ActiveGameWindowInfo {
  processName: string; // canonical lowercase with .exe, e.g. "p5r.exe"
  displayName: string; // original process name without .exe, e.g. "P5R"
  windowTitle: string;
  detectedAt: number;
}

export interface ActiveWindowTracker {
  isSupported: () => boolean;
  isEnabled: () => boolean;
  setEnabled: (enabled: boolean) => boolean;
  getLastDetected: () => ActiveGameWindowInfo | null;
  dispose: () => void;
}

const IGNORED_PROCESS_BASES = new Set([
  "kotoba",
  "electron",
  "explorer",
  "searchhost",
  "searchapp",
  "shellexperiencehost",
  "startmenuexperiencehost",
  "taskmgr",
  "dwm",
  "lockapp",
  "applicationframehost",
  "textinputhost",
  "powershell",
  "pwsh",
  "conhost",
  "cmd",
]);

/**
 * Normalizes any Windows process name or path into canonical lowercase `<name>.exe`.
 */
export function normalizeProcessName(raw: string): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^.*[\\/]/, "").toLowerCase();
  if (!cleaned) return "";
  return cleaned.endsWith(".exe") ? cleaned : `${cleaned}.exe`;
}

/**
 * Returns true if the process is Kotoba itself or a Windows OS shell utility that
 * should never trigger a game profile switch.
 */
export function isIgnoredActiveProcess(rawProcessName: string): boolean {
  const norm = normalizeProcessName(rawProcessName);
  if (!norm) return true;
  const base = norm.endsWith(".exe") ? norm.slice(0, -4) : norm;
  return IGNORED_PROCESS_BASES.has(base);
}

function buildActiveWindowPsScript(pollMs: number): string {
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class KotobaActiveWindow {
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    public static void Run(int pollMs) {
        bool running = true;
        var watcher = new Thread(() => {
            try { while (Console.In.ReadLine() != null) { } } catch { }
            running = false;
        });
        watcher.IsBackground = true;
        watcher.Start();

        string lastKey = "";
        var sb = new StringBuilder(256);

        while (running) {
            try {
                IntPtr hwnd = GetForegroundWindow();
                if (hwnd != IntPtr.Zero) {
                    uint pid = 0;
                    GetWindowThreadProcessId(hwnd, out pid);
                    if (pid > 0) {
                        string procName = "";
                        try {
                            using (var p = Process.GetProcessById((int)pid)) {
                                procName = p.ProcessName ?? "";
                            }
                        } catch { }

                        if (!string.IsNullOrEmpty(procName)) {
                            sb.Clear();
                            GetWindowText(hwnd, sb, sb.Capacity);
                            string title = sb.ToString().Replace("\\r", " ").Replace("\\n", " ").Replace("\\t", " ").Trim();
                            string key = procName + "\\t" + title;
                            if (key != lastKey) {
                                lastKey = key;
                                Console.Out.WriteLine("WIN:" + procName + "\\t" + title);
                                Console.Out.Flush();
                            }
                        }
                    }
                }
            } catch { }
            Thread.Sleep(pollMs);
        }
    }
}
'@
[KotobaActiveWindow]::Run(${Math.max(500, Math.min(5000, Math.round(pollMs)))})
`;
}

export function createActiveWindowTracker(options: {
  pollMs?: number;
  onActiveWindowChanged: (info: ActiveGameWindowInfo) => void;
}): ActiveWindowTracker {
  const isWin32 = process.platform === "win32";
  const pollMs = options.pollMs ?? 1200;

  let enabled = false;
  let proc: childProcess.ChildProcessWithoutNullStreams | null = null;
  let stdoutBuf = "";
  let lastDetected: ActiveGameWindowInfo | null = null;
  let disposed = false;

  function stopProcess(): void {
    const target = proc;
    proc = null;
    stdoutBuf = "";
    if (!target) return;
    try {
      target.stdin.end();
    } catch {
      /* ignore */
    }
    try {
      target.kill();
    } catch {
      /* ignore */
    }
  }

  function startProcess(): void {
    if (!isWin32 || disposed || (proc && !proc.killed)) return;
    const encoded = Buffer.from(buildActiveWindowPsScript(pollMs), "utf16le").toString("base64");
    try {
      const child = childProcess.spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-WindowStyle",
          "Hidden",
          "-ExecutionPolicy",
          "Bypass",
          "-EncodedCommand",
          encoded,
        ],
        {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          shell: false,
        }
      );

      proc = child;
      stdoutBuf = "";

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf-8");
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        for (const rawLine of lines) {
          if (!rawLine.startsWith("WIN:")) continue;
          const rest = rawLine.slice(4);
          const tabIdx = rest.indexOf("\t");
          const rawProc = tabIdx >= 0 ? rest.slice(0, tabIdx) : rest;
          const title = tabIdx >= 0 ? rest.slice(tabIdx + 1).trim() : "";

          if (isIgnoredActiveProcess(rawProc)) continue;
          const canonical = normalizeProcessName(rawProc);
          const displayName = rawProc.trim().replace(/\.exe$/i, "");
          if (
            lastDetected &&
            lastDetected.processName === canonical &&
            lastDetected.windowTitle === title
          ) {
            continue;
          }
          const info: ActiveGameWindowInfo = {
            processName: canonical,
            displayName: displayName || canonical,
            windowTitle: title,
            detectedAt: Date.now(),
          };
          lastDetected = info;
          options.onActiveWindowChanged(info);
        }
      });

      child.stderr.on("data", () => {
        /* drain */
      });

      child.on("exit", () => {
        if (proc === child) proc = null;
      });
      child.on("error", () => {
        if (proc === child) proc = null;
      });
    } catch {
      proc = null;
    }
  }

  return {
    isSupported: () => isWin32 && !disposed,
    isEnabled: () => enabled,
    setEnabled: (next: boolean) => {
      enabled = Boolean(next) && isWin32 && !disposed;
      if (enabled) {
        startProcess();
      } else {
        stopProcess();
      }
      return enabled;
    },
    getLastDetected: () => (lastDetected ? { ...lastDetected } : null),
    dispose: () => {
      disposed = true;
      enabled = false;
      stopProcess();
    },
  };
}
