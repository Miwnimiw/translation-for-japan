import { spawn, type ChildProcess } from "node:child_process";

/**
 * Zero-dependency Windows Global Mouse Hook (`WH_MOUSE_LL`) for gaming mouse buttons
 * (Mouse3 = Middle Click, Mouse4 = Side Back / X1, Mouse5 = Side Forward / X2),
 * optionally combined with Ctrl / Alt / Shift modifiers.
 *
 * - Only runs when at least one Global action (`captureScreen` / `toggleWindow`) uses a mouse button.
 * - Uses 0% CPU while idle (Win32 message loop) and auto-exits immediately when stdin closes.
 * - Swallows ONLY the matched button down/up so pressing Mouse4/Mouse5 for OCR never triggers
 *   Browser Back/Forward navigation behind the scenes.
 */

export type MouseHookAction = "capture" | "toggle";

export interface MouseShortcutSpec {
  button: 3 | 4 | 5;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

const MOUSE_BUTTON_MAP: Record<string, 3 | 4 | 5> = {
  mouse3: 3,
  mousemiddle: 3,
  middleclick: 3,
  mouse4: 4,
  xbutton1: 4,
  mouseback: 4,
  mouse5: 5,
  xbutton2: 5,
  mouseforward: 5,
};

export function parseMouseShortcutSpec(accelerator: string): MouseShortcutSpec | null {
  if (typeof accelerator !== "string") return null;
  const trimmed = accelerator.trim();
  if (!trimmed) return null;

  const parts = trimmed
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const mainToken = parts[parts.length - 1];
  const button = MOUSE_BUTTON_MAP[mainToken];
  if (!button) return null;

  let ctrl = false;
  let alt = false;
  let shift = false;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const mod = parts[i];
    if (mod === "commandorcontrol" || mod === "cmdorctrl" || mod === "ctrl" || mod === "control") {
      ctrl = true;
    } else if (mod === "alt" || mod === "option") {
      alt = true;
    } else if (mod === "shift") {
      shift = true;
    }
  }

  return { button, ctrl, alt, shift };
}

export function isMouseShortcut(accelerator: string): boolean {
  return parseMouseShortcutSpec(accelerator) !== null;
}

export function formatBindingRuleToken(action: MouseHookAction, spec: MouseShortcutSpec): string {
  return `${action}:${spec.button}:${spec.ctrl ? 1 : 0}:${spec.alt ? 1 : 0}:${spec.shift ? 1 : 0}`;
}

function buildPowerShellScript(ruleTokens: string[]): string {
  const escapedRules = ruleTokens.join(",");
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -ReferencedAssemblies 'System.Windows.Forms' -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class KotobaMouseHook {
    private const int WH_MOUSE_LL = 14;
    private const int WM_MBUTTONDOWN = 0x0207;
    private const int WM_MBUTTONUP = 0x0208;
    private const int WM_XBUTTONDOWN = 0x020B;
    private const int WM_XBUTTONUP = 0x020C;
    private const int VK_SHIFT = 0x10;
    private const int VK_CONTROL = 0x11;
    private const int VK_MENU = 0x12;

    private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int x; public int y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSLLHOOKSTRUCT {
        public POINT pt;
        public uint mouseData;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    private struct Rule {
        public string Action;
        public int Button;
        public bool Ctrl;
        public bool Alt;
        public bool Shift;
    }

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    private static IntPtr _hookID = IntPtr.Zero;
    private static LowLevelMouseProc _proc = HookCallback;
    private static readonly List<Rule> _rules = new List<Rule>();
    private static int _swallowedButton = 0;

    public static void Run(string rulesSpec) {
        _rules.Clear();
        if (!string.IsNullOrEmpty(rulesSpec)) {
            foreach (var raw in rulesSpec.Split(',')) {
                var p = raw.Split(':');
                if (p.Length != 5) continue;
                _rules.Add(new Rule {
                    Action = p[0],
                    Button = int.Parse(p[1]),
                    Ctrl = p[2] == "1",
                    Alt = p[3] == "1",
                    Shift = p[4] == "1"
                });
            }
        }

        using (var curProcess = Process.GetCurrentProcess())
        using (var curModule = curProcess.MainModule) {
            IntPtr hMod = curModule != null ? GetModuleHandle(curModule.ModuleName) : IntPtr.Zero;
            _hookID = SetWindowsHookEx(WH_MOUSE_LL, _proc, hMod, 0);
        }

        if (_hookID == IntPtr.Zero) {
            Console.Error.WriteLine("HOOK_FAILED");
            return;
        }

        // Exit cleanly if parent Electron process closes stdin or terminates.
        var stdinWatcher = new Thread(() => {
            try {
                while (Console.In.ReadLine() != null) { }
            } catch { }
            try { Application.Exit(); } catch { }
        });
        stdinWatcher.IsBackground = true;
        stdinWatcher.Start();

        Console.Out.WriteLine("READY");
        Console.Out.Flush();
        Application.Run();
        UnhookWindowsHookEx(_hookID);
    }

    private static bool IsDown(int vk) {
        return (GetAsyncKeyState(vk) & 0x8000) != 0;
    }

    private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
        if (nCode >= 0) {
            int msg = wParam.ToInt32();
            int btn = 0;
            bool isDown = false;
            bool isUp = false;

            if (msg == WM_MBUTTONDOWN) { btn = 3; isDown = true; }
            else if (msg == WM_MBUTTONUP) { btn = 3; isUp = true; }
            else if (msg == WM_XBUTTONDOWN || msg == WM_XBUTTONUP) {
                var data = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                int xBtn = (int)((data.mouseData >> 16) & 0xFFFF);
                if (xBtn == 1) btn = 4;
                else if (xBtn == 2) btn = 5;
                isDown = (msg == WM_XBUTTONDOWN);
                isUp = (msg == WM_XBUTTONUP);
            }

            if (btn != 0) {
                if (isUp && _swallowedButton == btn) {
                    _swallowedButton = 0;
                    return (IntPtr)1;
                }
                if (isDown) {
                    bool ctrl = IsDown(VK_CONTROL);
                    bool alt = IsDown(VK_MENU);
                    bool shift = IsDown(VK_SHIFT);
                    for (int i = 0; i < _rules.Count; i++) {
                        var r = _rules[i];
                        if (r.Button == btn && r.Ctrl == ctrl && r.Alt == alt && r.Shift == shift) {
                            _swallowedButton = btn;
                            Console.Out.WriteLine("TRIGGER:" + r.Action);
                            Console.Out.Flush();
                            return (IntPtr)1;
                        }
                    }
                }
            }
        }
        return CallNextHookEx(_hookID, nCode, wParam, lParam);
    }
}
'@
[KotobaMouseHook]::Run('${escapedRules}')
`;
}

export class WindowsMouseHookManager {
  private proc: ChildProcess | null = null;
  private activeKey = "";
  private stdoutBuf = "";
  private readonly onTrigger: (action: MouseHookAction) => void;

  constructor(onTrigger: (action: MouseHookAction) => void) {
    this.onTrigger = onTrigger;
  }

  /**
   * Configures active global mouse bindings. Spawns the Windows WH_MOUSE_LL worker
   * only when at least one binding is set; stops the worker immediately when empty.
   * Returns `true` if mouse hooks are active on Windows.
   */
  configure(bindings: {
    capture?: MouseShortcutSpec | null;
    toggle?: MouseShortcutSpec | null;
  }): boolean {
    const tokens: string[] = [];
    if (bindings.capture) {
      tokens.push(formatBindingRuleToken("capture", bindings.capture));
    }
    if (bindings.toggle) {
      tokens.push(formatBindingRuleToken("toggle", bindings.toggle));
    }

    if (tokens.length === 0) {
      this.stop();
      return false;
    }

    if (process.platform !== "win32") {
      this.stop();
      return false;
    }

    const nextKey = tokens.join(",");
    if (this.proc && !this.proc.killed && this.activeKey === nextKey) {
      return true;
    }

    this.stop();
    this.activeKey = nextKey;

    const psScript = buildPowerShellScript(tokens);
    const encoded = Buffer.from(psScript, "utf16le").toString("base64");

    try {
      const child = spawn(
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
        }
      );

      this.proc = child;
      this.stdoutBuf = "";

      child.stdout?.on("data", (chunk: Buffer) => {
        this.stdoutBuf += chunk.toString("utf8");
        const lines = this.stdoutBuf.split(/\r?\n/);
        this.stdoutBuf = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (line === "TRIGGER:capture") {
            this.onTrigger("capture");
          } else if (line === "TRIGGER:toggle") {
            this.onTrigger("toggle");
          }
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        const msg = chunk.toString("utf8").trim();
        if (msg && !msg.startsWith("#< CLIXML") && !msg.startsWith("<Objs")) {
          console.warn("[Kotoba][MouseHook]", msg);
        }
      });

      child.on("exit", () => {
        if (this.proc === child) {
          this.proc = null;
          this.activeKey = "";
        }
      });

      child.on("error", (err) => {
        console.warn("[Kotoba][MouseHook] Spawn error:", err.message);
        if (this.proc === child) {
          this.proc = null;
          this.activeKey = "";
        }
      });

      return true;
    } catch (err) {
      console.warn("[Kotoba][MouseHook] Failed to start:", err);
      this.activeKey = "";
      return false;
    }
  }

  stop(): void {
    const child = this.proc;
    this.proc = null;
    this.activeKey = "";
    this.stdoutBuf = "";
    if (!child) return;
    try {
      child.stdin?.end();
    } catch {
      /* ignore */
    }
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
}
