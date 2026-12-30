"use client";

import { useEffect, useState } from "react";
import {
  Cable,
  Check,
  Copy,
  Link2,
  Play,
  PlugZap,
  Radio,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Unplug,
} from "lucide-react";
import { HOOK_CLIENT_PRESETS } from "@/lib/hook-bridge-core";

interface HookBridgePanelProps {
  isElectron: boolean;
  extractSpeakerName: boolean;
  onToggleExtractSpeaker: (enabled: boolean) => void;
  onEnsureOverlayOpen?: () => Promise<void> | void;
  onBrowserDemoInject?: (sampleText: string) => void;
}

const DEMO_HOOK_LINE = "【アリス】「おはよう！今日もいい天気だね。」";

export default function HookBridgePanel({
  isElectron,
  extractSpeakerName,
  onToggleExtractSpeaker,
  onEnsureOverlayOpen,
  onBrowserDemoInject,
}: HookBridgePanelProps) {
  const [hookState, setHookState] = useState<DesktopHookBridgeState | null>(null);
  const [portInput, setPortInput] = useState("9009");
  const [clientUrlInput, setClientUrlInput] = useState("ws://127.0.0.1:6677");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busyServer, setBusyServer] = useState(false);

  useEffect(() => {
    if (!isElectron) return;
    const api = typeof window !== "undefined" ? window.electronAPI : undefined;
    if (!api?.getScreenHookState) return;

    void api.getScreenHookState().then((st) => {
      if (!st) return;
      setHookState(st);
      setPortInput(String(st.serverPort));
      setClientUrlInput(st.clientUrl);
    });

    const off = api.onScreenHookStateChanged?.((st) => {
      setHookState(st);
    });
    return () => {
      off?.();
    };
  }, [isElectron]);

  async function copyEndpoint(key: string, value: string) {
    try {
      if (window.electronAPI?.copyToClipboard) {
        await window.electronAPI.copyToClipboard(value);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      /* ignore clipboard error */
    }
  }

  async function handleToggleServer() {
    const api = window.electronAPI;
    if (!api || busyServer) return;
    setBusyServer(true);
    try {
      if (hookState?.serverRunning) {
        const next = await api.stopScreenHookServer?.();
        if (next) setHookState(next);
      } else {
        const parsedPort = Number(portInput.trim());
        const next = await api.startScreenHookServer?.(
          Number.isFinite(parsedPort) ? parsedPort : 9009
        );
        if (next) {
          setHookState(next);
          setPortInput(String(next.serverPort));
          if (next.serverRunning) {
            await onEnsureOverlayOpen?.();
          }
        }
      }
    } finally {
      setBusyServer(false);
    }
  }

  async function handleToggleClient(overrideUrl?: string) {
    const api = window.electronAPI;
    if (!api) return;
    const isActive =
      hookState?.clientStatus === "connected" || hookState?.clientStatus === "connecting";
    if (isActive && !overrideUrl) {
      const next = await api.disconnectScreenHookClient?.();
      if (next) setHookState(next);
      return;
    }
    const targetUrl = (overrideUrl ?? clientUrlInput).trim();
    if (overrideUrl) setClientUrlInput(overrideUrl);
    const next = await api.connectScreenHookClient?.(targetUrl);
    if (next) {
      setHookState(next);
      await onEnsureOverlayOpen?.();
    }
  }

  async function handleToggleThread(threadId: string) {
    const api = window.electronAPI;
    if (!api?.selectScreenHookThreads || !hookState) return;
    const current = hookState.selectedThreadIds;
    const nextIds = current.includes(threadId)
      ? current.filter((id) => id !== threadId)
      : [...current, threadId];
    const next = await api.selectScreenHookThreads(nextIds);
    if (next) setHookState(next);
  }

  async function handleInjectDemo() {
    if (!isElectron) {
      onBrowserDemoInject?.(DEMO_HOOK_LINE);
      return;
    }
    await onEnsureOverlayOpen?.();
    const next = await window.electronAPI?.injectScreenHookTestText?.(DEMO_HOOK_LINE);
    if (next) setHookState(next);
  }

  const activePort = hookState?.serverPort ?? 9009;
  const wsEndpoint = `ws://127.0.0.1:${activePort}`;
  const httpEndpoint = `http://127.0.0.1:${activePort}/hook`;
  const clientStatus = hookState?.clientStatus ?? "disconnected";
  const selectedIds = hookState?.selectedThreadIds ?? [];

  return (
    <section className="rounded-xl border border-violet-500/30 bg-violet-500/[0.04] dark:bg-violet-500/[0.06] p-4 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-ink dark:text-ink-dark flex items-center gap-1.5">
              <Cable size={15} className="text-violet-600 dark:text-violet-400" />
              Game Text Hook Bridge (รับข้อความตรงจาก Visual Novel)
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 px-2 py-0.5 text-[10px] font-medium">
              <ShieldCheck size={10} />
              ไม่ฉีด DLL · Loopback 127.0.0.1
            </span>
            {hookState?.serverRunning && (
              <span className="inline-flex items-center gap-1 rounded-full bg-violet-500/15 text-violet-700 dark:text-violet-200 border border-violet-500/30 px-2 py-0.5 text-[10px] font-medium">
                <Radio size={10} className="animate-pulse" />
                Server :{hookState.serverPort} ({hookState.serverClientsCount} เชื่อมต่อ)
              </span>
            )}
            {clientStatus === "connected" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-200 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-medium">
                Client เชื่อมต่อแล้ว
              </span>
            )}
          </div>
          <p className="text-xs text-ink-soft dark:text-ink-dark/65 mt-1">
            รับข้อความตรงจาก Textractor, Agent, LunaHook หรือสคริปต์ผ่าน WebSocket/HTTP แบบ 0ms แม่นยำ 100% พร้อมคัดกรอง Thread และแยกป้ายชื่อตัวละคร (Speaker Badge) อัตโนมัติ
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleInjectDemo()}
          className="kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-paper dark:bg-paper-dark px-3 py-1.5 text-xs font-medium text-violet-700 dark:text-violet-300 hover:bg-violet-500/10 shrink-0"
        >
          <Sparkles size={13} />
          ทดสอบส่ง Hook จำลอง
        </button>
      </div>

      {hookState?.lastError && (
        <div className="rounded-lg border border-vermilion/30 bg-vermilion/10 px-3 py-2 text-xs text-vermilion">
          {hookState.lastError}
        </div>
      )}

      {!isElectron ? (
        <div className="rounded-lg border border-line/70 dark:border-line-dark/70 bg-paper/70 dark:bg-paper-dark/60 px-3 py-2.5 text-xs text-ink-soft dark:text-ink-dark/65 flex flex-wrap items-center justify-between gap-2">
          <span>
            WebSocket/HTTP Hook Bridge ทำงานบน <strong>Kotoba Desktop (Windows)</strong> — ในเบราว์เซอร์สามารถกด &ldquo;ทดสอบส่ง Hook จำลอง&rdquo; เพื่อลองป้ายชื่อตัวละครบน Overlay ได้ทันที
          </span>
          <label className="inline-flex items-center gap-2 text-ink dark:text-ink-dark cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={extractSpeakerName}
              onChange={(e) => onToggleExtractSpeaker(e.target.checked)}
              className="accent-violet-600"
            />
            แยกชื่อตัวละครอัตโนมัติ (Speaker Badge)
          </label>
        </div>
      ) : (
        <>
          {/* Dual Mode Cards: Local Server + Outbound Client */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
            {/* Mode A: Built-in Loopback WebSocket + HTTP /hook Server */}
            <div className="rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-ink dark:text-ink-dark">
                  <Radio size={13} className="text-violet-600 dark:text-violet-400" />
                  โหมด 1: เปิดรับข้อความ (Server 127.0.0.1)
                </div>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                    hookState?.serverRunning
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : "bg-ink/10 dark:bg-white/10 text-ink-soft dark:text-ink-dark/60"
                  }`}
                >
                  {hookState?.serverRunning ? "กำลังเปิดรับ" : "ปิดอยู่"}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <label className="text-[11px] text-ink-soft dark:text-ink-dark/65 shrink-0">
                  พอร์ต:
                </label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  disabled={Boolean(hookState?.serverRunning)}
                  value={portInput}
                  onChange={(e) => setPortInput(e.target.value)}
                  className="focus-ring w-24 rounded-md border border-line dark:border-line-dark bg-transparent px-2 py-1 font-mono text-xs text-ink dark:text-ink-dark disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={busyServer}
                  onClick={() => void handleToggleServer()}
                  className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-white ${
                    hookState?.serverRunning
                      ? "bg-rose-600 hover:bg-rose-700"
                      : "bg-violet-600 hover:bg-violet-700"
                  }`}
                >
                  {hookState?.serverRunning ? <Square size={11} /> : <Play size={11} />}
                  {hookState?.serverRunning ? "หยุด Server" : "เปิดรับ Hook"}
                </button>
              </div>

              <div className="space-y-1 pt-0.5 text-[11px]">
                <div className="flex items-center justify-between gap-2 rounded bg-ink/[0.03] dark:bg-white/[0.04] px-2 py-1 font-mono text-ink-soft dark:text-ink-dark/75">
                  <span className="truncate">WS: {wsEndpoint}</span>
                  <button
                    type="button"
                    onClick={() => void copyEndpoint("ws", wsEndpoint)}
                    className="inline-flex items-center gap-0.5 text-violet-600 dark:text-violet-300 hover:underline shrink-0"
                  >
                    {copiedKey === "ws" ? <Check size={11} /> : <Copy size={11} />}
                    {copiedKey === "ws" ? "คัดลอกแล้ว" : "คัดลอก"}
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 rounded bg-ink/[0.03] dark:bg-white/[0.04] px-2 py-1 font-mono text-ink-soft dark:text-ink-dark/75">
                  <span className="truncate">POST: {httpEndpoint}</span>
                  <button
                    type="button"
                    onClick={() => void copyEndpoint("http", httpEndpoint)}
                    className="inline-flex items-center gap-0.5 text-violet-600 dark:text-violet-300 hover:underline shrink-0"
                  >
                    {copiedKey === "http" ? <Check size={11} /> : <Copy size={11} />}
                    {copiedKey === "http" ? "คัดลอกแล้ว" : "คัดลอก"}
                  </button>
                </div>
              </div>
            </div>

            {/* Mode B: Outbound WebSocket Client (Textractor / Agent / LunaHook) */}
            <div className="rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-ink dark:text-ink-dark">
                  <Link2 size={13} className="text-sky-600 dark:text-sky-400" />
                  โหมด 2: เชื่อมต่อโปรแกรม Hook (Client)
                </div>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                    clientStatus === "connected"
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : clientStatus === "connecting"
                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        : clientStatus === "error"
                          ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                          : "bg-ink/10 dark:bg-white/10 text-ink-soft dark:text-ink-dark/60"
                  }`}
                >
                  {clientStatus === "connected"
                    ? "เชื่อมต่อแล้ว"
                    : clientStatus === "connecting"
                      ? "กำลังรอเชื่อมต่อ..."
                      : clientStatus === "error"
                        ? "เชื่อมไม่สำเร็จ"
                        : "ไม่ได้เชื่อมต่อ"}
                </span>
              </div>

              {/* Quick 1-click Presets */}
              <div className="flex flex-wrap items-center gap-1">
                {HOOK_CLIENT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setClientUrlInput(preset.url)}
                    className={`kotoba-btn focus-ring rounded border px-2 py-0.5 text-[10px] font-medium ${
                      clientUrlInput === preset.url
                        ? "bg-sky-600 border-sky-600 text-white"
                        : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70 hover:border-sky-400"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={clientUrlInput}
                  onChange={(e) => setClientUrlInput(e.target.value)}
                  placeholder="ws://127.0.0.1:6677"
                  className="focus-ring flex-1 min-w-0 rounded-md border border-line dark:border-line-dark bg-transparent px-2 py-1 font-mono text-[11px] text-ink dark:text-ink-dark"
                />
                <button
                  type="button"
                  onClick={() => void handleToggleClient()}
                  className={`kotoba-btn focus-ring inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium text-white shrink-0 ${
                    clientStatus === "connected" || clientStatus === "connecting"
                      ? "bg-amber-600 hover:bg-amber-700"
                      : "bg-sky-600 hover:bg-sky-700"
                  }`}
                >
                  {clientStatus === "connected" || clientStatus === "connecting" ? (
                    <>
                      <Unplug size={12} />
                      ตัดการเชื่อมต่อ
                    </>
                  ) : (
                    <>
                      <PlugZap size={12} />
                      เชื่อมต่อ
                    </>
                  )}
                </button>
              </div>
              <p className="text-[10px] text-ink-soft dark:text-ink-dark/55">
                ระบบจะลองเชื่อมต่อใหม่อัตโนมัติทุก 2.5 วินาทีเมื่อเปิด Textractor / Agent / LunaHook ตามหลัง
              </p>
            </div>
          </div>

          {/* Speaker Extractor + Burst Debounce Controls */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-1 border-t border-violet-500/20 text-xs">
            <label className="inline-flex items-center gap-2 text-ink dark:text-ink-dark cursor-pointer">
              <input
                type="checkbox"
                checked={extractSpeakerName}
                onChange={(e) => onToggleExtractSpeaker(e.target.checked)}
                className="accent-violet-600"
              />
              แยกชื่อตัวละครอัตโนมัติ (แสดงป้าย Speaker Badge บน Overlay)
            </label>

            <label className="flex items-center gap-2 min-w-[230px]">
              <span className="text-ink dark:text-ink-dark shrink-0">
                รวมคำไหล (Burst Debounce):
              </span>
              <input
                type="range"
                min={0}
                max={400}
                step={20}
                value={hookState?.debounceMs ?? 80}
                onChange={(e) =>
                  void window.electronAPI?.updateScreenHookConfig?.({
                    debounceMs: Number(e.target.value),
                  })
                }
                className="w-28 accent-violet-600"
              />
              <span className="font-mono text-[11px] text-ink-soft dark:text-ink-dark/65 w-10 text-right">
                {hookState?.debounceMs ?? 80}ms
              </span>
            </label>
          </div>

          {/* Multi-Thread Selector Table */}
          <div className="rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark overflow-hidden text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-line dark:border-line-dark bg-violet-500/[0.04]">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-ink dark:text-ink-dark">
                  ตัวเลือกแชนเนลข้อความเกม (Multi-Thread Selector)
                </span>
                <span className="rounded-full bg-violet-500/15 text-violet-700 dark:text-violet-300 px-2 py-0.5 text-[10px] font-medium">
                  {selectedIds.length > 0
                    ? `กำลังล็อก ${selectedIds.length} แชนเนล`
                    : "รับทุกแชนเนลอัตโนมัติ (ติ๊กเพื่อล็อกเฉพาะบทพูด)"}
                </span>
              </div>
              {(hookState?.threads.length ?? 0) > 0 && (
                <div className="flex items-center gap-2">
                  {selectedIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void window.electronAPI?.selectScreenHookThreads?.([])}
                      className="text-[11px] text-violet-700 dark:text-violet-300 hover:underline"
                    >
                      ปลดล็อกทั้งหมด
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void window.electronAPI?.clearScreenHookThreads?.()}
                    className="inline-flex items-center gap-1 text-[11px] text-ink-soft hover:text-vermilion"
                  >
                    <Trash2 size={11} />
                    ล้างรายการ
                  </button>
                </div>
              )}
            </div>

            {!hookState || hookState.threads.length === 0 ? (
              <p className="px-3 py-4 text-center text-[11px] text-ink-soft dark:text-ink-dark/55">
                ยังไม่มีข้อความเข้ามาจาก Hook — เปิดรับ Hook ด้านบนหรือกด &ldquo;ทดสอบส่ง Hook จำลอง&rdquo;
              </p>
            ) : (
              <div className="divide-y divide-line/60 dark:divide-line-dark/60 max-h-44 overflow-y-auto">
                {hookState.threads.map((th) => {
                  const locked = selectedIds.includes(th.id);
                  return (
                    <label
                      key={th.id}
                      className={`flex items-start justify-between gap-3 px-3 py-2 cursor-pointer transition-colors ${
                        locked
                          ? "bg-violet-500/10"
                          : "hover:bg-ink/[0.02] dark:hover:bg-white/[0.03]"
                      }`}
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={locked}
                          onChange={() => void handleToggleThread(th.id)}
                          className="mt-0.5 accent-violet-600 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-ink dark:text-ink-dark truncate">
                              {th.name}
                            </span>
                            <span className="font-mono text-[10px] text-ink-soft dark:text-ink-dark/55">
                              #{th.id}
                            </span>
                          </div>
                          <p className="font-jp text-[11px] text-ink-soft dark:text-ink-dark/70 truncate">
                            {th.lastText}
                          </p>
                        </div>
                      </div>
                      <span className="font-mono text-[10px] text-ink-soft dark:text-ink-dark/55 shrink-0">
                        {th.messageCount}x
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
