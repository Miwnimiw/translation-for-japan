"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useMotionPreferences } from "@/hooks/useMotionPreferences";
import {
  ALL_CLOUD_PROVIDERS,
  CLOUD_PROVIDER_PRESETS,
  DEFAULT_CLOUD_AI_SETTINGS,
  getCloudAiSettings,
  isNonGeminiCloudProviderId,
  saveCloudAiSettings,
  type CloudAiSettings,
  type CloudProviderId,
  type NonGeminiCloudProviderId,
} from "@/lib/cloud-ai-settings";

const KEY_SOURCE_LABEL: Record<DesktopKeySource, string> = {
  saved: "บันทึกไว้ในเครื่องนี้ (เข้ารหัส)",
  environment: "ตัวแปรระบบ",
  "env-file": ".env.local (โหมดนักพัฒนา)",
  none: "ยังไม่ได้ตั้งค่า",
};

interface CloudAiProviderSettingsProps {
  desktop: DesktopStatus | null;
  onDesktopStatusChange: (next: DesktopStatus) => void;
  ocrEngine: DesktopOcrEngine;
  onSwitchToWindowsOcr: () => void;
  geminiConfigSlot?: ReactNode;
  onActiveProviderChange?: (provider: CloudProviderId) => void;
}

type ServerCloudKeyStatuses = Record<
  NonGeminiCloudProviderId,
  { configured: boolean; source: "saved" | "environment" | "none" }
>;

export default function CloudAiProviderSettings({
  desktop,
  onDesktopStatusChange,
  ocrEngine,
  onSwitchToWindowsOcr,
  geminiConfigSlot,
  onActiveProviderChange,
}: CloudAiProviderSettingsProps) {
  const { shouldAnimate } = useMotionPreferences();
  const [settings, setSettings] = useState<CloudAiSettings>({
    ...DEFAULT_CLOUD_AI_SETTINGS,
    models: { ...DEFAULT_CLOUD_AI_SETTINGS.models },
  });
  const [serverStatuses, setServerStatuses] = useState<ServerCloudKeyStatuses | null>(null);
  const [cloudKeyInput, setCloudKeyInput] = useState("");
  const [cloudKeyBusy, setCloudKeyBusy] = useState(false);
  const [cloudKeyMessage, setCloudKeyMessage] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [testingConn, setTestingConn] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [scrollTrigger, setScrollTrigger] = useState(0);

  const configSectionRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  const refreshServerKeyStatuses = useCallback(async () => {
    try {
      const res = await fetch("/api/cloud-llm/test");
      const data = await res.json().catch(() => null);
      if (isMountedRef.current && data?.success && data.providers) {
        setServerStatuses(data.providers as ServerCloudKeyStatuses);
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const loaded = getCloudAiSettings();
    setSettings(loaded);
    onActiveProviderChange?.(loaded.activeProvider);
    void refreshServerKeyStatuses();
    return () => {
      isMountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [onActiveProviderChange, refreshServerKeyStatuses]);

  useEffect(() => {
    if (scrollTrigger === 0) return;
    const rafId = window.requestAnimationFrame(() => {
      const target = configSectionRef.current;
      if (!target) return;
      const behavior: ScrollBehavior = shouldAnimate ? "smooth" : "auto";
      let scrollParent: HTMLElement | null = target.parentElement;
      while (
        scrollParent &&
        scrollParent !== document.body &&
        scrollParent !== document.documentElement
      ) {
        const style = window.getComputedStyle(scrollParent);
        if (style.overflowY === "auto" || style.overflowY === "scroll") {
          break;
        }
        scrollParent = scrollParent.parentElement;
      }

      if (
        scrollParent &&
        scrollParent !== document.body &&
        scrollParent !== document.documentElement
      ) {
        const parentRect = scrollParent.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const nextTop = Math.max(
          0,
          scrollParent.scrollTop + (targetRect.top - parentRect.top) - 12
        );
        scrollParent.scrollTo({ top: nextTop, behavior });
      } else {
        target.scrollIntoView({ behavior, block: "start" });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [scrollTrigger, shouldAnimate]);

  const activeProvider = settings.activeProvider;
  const activeMeta = CLOUD_PROVIDER_PRESETS[activeProvider];
  const activeNonGemini: NonGeminiCloudProviderId | null = isNonGeminiCloudProviderId(
    activeProvider
  )
    ? activeProvider
    : null;

  function getProviderKeyStatus(id: CloudProviderId): {
    configured: boolean;
    source: DesktopKeySource;
  } {
    if (id === "gemini") {
      if (desktop) {
        return { configured: desktop.apiKeyConfigured, source: desktop.apiKeySource };
      }
      return { configured: false, source: "none" };
    }
    const fromDesktop = desktop?.cloudKeyStatuses?.[id];
    if (fromDesktop) return fromDesktop;
    const fromServer = serverStatuses?.[id];
    if (fromServer) return fromServer;
    return { configured: false, source: "none" };
  }

  function handleSelectProvider(nextId: CloudProviderId) {
    if (nextId !== activeProvider) {
      abortRef.current?.abort();
      setCloudKeyInput("");
      setCloudKeyMessage(null);
      setTestResult(null);
      setFetchedModels([]);
      const updated = saveCloudAiSettings({ activeProvider: nextId });
      setSettings(updated);
      onActiveProviderChange?.(nextId);
    }
    setScrollTrigger((n) => n + 1);
  }

  function handleModelChange(preset: NonGeminiCloudProviderId, nextModel: string) {
    const updated = saveCloudAiSettings({ models: { [preset]: nextModel } });
    setSettings(updated);
    setTestResult(null);
  }

  function handleCustomBaseUrlChange(nextUrl: string) {
    const updated = saveCloudAiSettings({ customBaseUrl: nextUrl });
    setSettings(updated);
    setTestResult(null);
  }

  async function runConnectionTest(
    preset: NonGeminiCloudProviderId,
    model: string,
    customBaseUrl: string
  ) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const meta = CLOUD_PROVIDER_PRESETS[preset];
    setTestingConn(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/cloud-llm/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          preset,
          model,
          ...(preset === "custom" ? { baseUrl: customBaseUrl } : {}),
        }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => null);
      if (!isMountedRef.current || controller.signal.aborted) return;

      if (res.ok && data?.success && data?.connected) {
        if (Array.isArray(data.availableModels) && data.availableModels.length > 0) {
          setFetchedModels(data.availableModels);
        }
        setTestResult({
          ok: true,
          text: data.message || `เชื่อมต่อ ${meta.badgeLabel} สำเร็จ`,
        });
      } else {
        setTestResult({
          ok: false,
          text: data?.error?.message || "ไม่สามารถเชื่อมต่อผู้ให้บริการ AI ได้",
        });
      }
    } catch (err) {
      if (!isMountedRef.current || controller.signal.aborted) return;
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : "เชื่อมต่อไม่สำเร็จ",
      });
    } finally {
      if (isMountedRef.current) setTestingConn(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  async function handleSaveCloudKey() {
    const cleaned = cloudKeyInput.replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
    if (!activeNonGemini || !window.electronAPI?.setCloudApiKey || !cleaned) return;
    setCloudKeyBusy(true);
    setCloudKeyMessage(null);
    setTestResult(null);
    try {
      const res = await window.electronAPI.setCloudApiKey(activeNonGemini, cleaned);
      if (!isMountedRef.current) return;
      if (res.ok) {
        setCloudKeyInput("");
        if (res.status) onDesktopStatusChange(res.status);
        setCloudKeyMessage({
          ok: true,
          text: `บันทึก API Key สำหรับ ${activeMeta.badgeLabel} แล้ว (เข้ารหัส DPAPI)`,
        });
        void refreshServerKeyStatuses();
        const canAutoTest =
          activeNonGemini !== "custom" || Boolean(settings.customBaseUrl.trim());
        if (canAutoTest) {
          void runConnectionTest(
            activeNonGemini,
            settings.models[activeNonGemini],
            settings.customBaseUrl
          );
        }
      } else {
        setCloudKeyMessage({ ok: false, text: res.error || "บันทึก API Key ไม่สำเร็จ" });
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      setCloudKeyMessage({
        ok: false,
        text: err instanceof Error ? err.message : "บันทึก API Key ไม่สำเร็จ",
      });
    } finally {
      if (isMountedRef.current) setCloudKeyBusy(false);
    }
  }

  async function handleRemoveCloudKey() {
    if (!activeNonGemini || !window.electronAPI?.clearCloudApiKey) return;
    setCloudKeyBusy(true);
    setCloudKeyMessage(null);
    setTestResult(null);
    try {
      const res = await window.electronAPI.clearCloudApiKey(activeNonGemini);
      if (!isMountedRef.current) return;
      if (res.status) onDesktopStatusChange(res.status);
      setCloudKeyMessage(
        res.ok
          ? { ok: true, text: `ลบ API Key ของ ${activeMeta.badgeLabel} แล้ว` }
          : { ok: false, text: res.error || "ลบ API Key ไม่สำเร็จ" }
      );
      void refreshServerKeyStatuses();
    } catch (err) {
      if (!isMountedRef.current) return;
      setCloudKeyMessage({
        ok: false,
        text: err instanceof Error ? err.message : "ลบ API Key ไม่สำเร็จ",
      });
    } finally {
      if (isMountedRef.current) setCloudKeyBusy(false);
    }
  }

  async function handleTestConnection() {
    if (!activeNonGemini || testingConn) return;
    await runConnectionTest(
      activeNonGemini,
      settings.models[activeNonGemini],
      settings.customBaseUrl
    );
  }

  async function handleFetchModels() {
    if (!activeNonGemini || loadingModels) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoadingModels(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/cloud-llm/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "models",
          preset: activeNonGemini,
          ...(activeNonGemini === "custom" ? { baseUrl: settings.customBaseUrl } : {}),
        }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => null);
      if (!isMountedRef.current || controller.signal.aborted) return;

      if (res.ok && data?.success && Array.isArray(data.models)) {
        setFetchedModels(data.models);
        if (!settings.models[activeNonGemini] && data.models.length > 0) {
          handleModelChange(activeNonGemini, data.models[0]);
        }
        setTestResult({
          ok: true,
          text: data.message || `โหลดรายชื่อโมเดลสำเร็จ (${data.models.length} โมเดล)`,
        });
      } else {
        setTestResult({
          ok: false,
          text: data?.error?.message || "ไม่สามารถโหลดรายชื่อโมเดลได้",
        });
      }
    } catch (err) {
      if (!isMountedRef.current || controller.signal.aborted) return;
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : "โหลดรายชื่อโมเดลไม่สำเร็จ",
      });
    } finally {
      if (isMountedRef.current) setLoadingModels(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  function handleOpenDocs(url: string) {
    if (!url) return;
    if (window.electronAPI?.openExternal) {
      void window.electronAPI.openExternal(url);
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  const activeKeyStatus = getProviderKeyStatus(activeProvider);

  return (
    <div className="space-y-4">
      {/* Active Provider Selector Card */}
      <div className="border border-line dark:border-line-dark rounded-lg p-4 space-y-3">
        <div>
          <p className="text-sm font-medium text-ink dark:text-ink-dark">
            ผู้ให้บริการ Cloud AI หลัก (Active Provider)
          </p>
          <p className="text-xs text-ink-soft dark:text-ink-dark/55 mt-0.5">
            เลือกค่าย AI ที่ใช้แปลข้อความและวิเคราะห์คำศัพท์ (ระบบพจนานุกรมในเครื่อง, แคช และ Local AI ยังทำงานก่อนตามปกติ)
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {ALL_CLOUD_PROVIDERS.map((id) => {
            const meta = CLOUD_PROVIDER_PRESETS[id];
            const selected = activeProvider === id;
            const keyStatus = getProviderKeyStatus(id);
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleSelectProvider(id)}
                aria-pressed={selected}
                className={`kotoba-btn focus-ring flex items-center justify-between gap-1.5 rounded-md border px-3 py-2 text-left text-xs font-medium transition-colors ${
                  selected
                    ? "border-ai-600 bg-ai-600 text-white"
                    : "border-line dark:border-line-dark text-ink dark:text-ink-dark hover:border-ai-400"
                }`}
              >
                <span className="truncate">{meta.label}</span>
                {keyStatus.configured && (
                  <span
                    title="ตั้งค่า API Key แล้ว"
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      selected ? "bg-emerald-300" : "bg-emerald-500"
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>

        {activeMeta.freeTierHint && (
          <p className="text-xs text-ink-soft dark:text-ink-dark/60 flex items-center gap-1.5">
            <ShieldCheck size={13} className="shrink-0 text-ai-600 dark:text-ai-300" />
            <span>{activeMeta.freeTierHint}</span>
          </p>
        )}
      </div>

      {/* Selected Provider Configuration Section (auto-scrolled into view on selection) */}
      <div ref={configSectionRef} className="scroll-mt-4">
        {activeProvider === "gemini"
          ? geminiConfigSlot
          : activeNonGemini && (
        <div className="border border-line dark:border-line-dark rounded-lg p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-ink dark:text-ink-dark">
              {testResult ? (
                testResult.ok ? (
                  <Wifi size={15} className="text-ai-600 dark:text-ai-300 shrink-0" />
                ) : (
                  <WifiOff size={15} className="text-vermilion shrink-0" />
                )
              ) : (
                <KeyRound size={15} className="text-ai-600 dark:text-ai-300 shrink-0" />
              )}
              <span>ตั้งค่า {activeMeta.label}</span>
            </div>
            <div className="flex items-center gap-2">
              {activeMeta.docsUrl && (
                <button
                  type="button"
                  onClick={() => handleOpenDocs(activeMeta.docsUrl)}
                  className="kotoba-btn focus-ring inline-flex items-center gap-1 text-xs text-ink-soft dark:text-ink-dark/60 hover:text-ai-600 dark:hover:text-ai-300 px-2 py-1 rounded"
                >
                  รับ API Key
                  <ExternalLink size={11} />
                </button>
              )}
              <button
                type="button"
                onClick={handleTestConnection}
                disabled={testingConn}
                className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
              >
                {testingConn && <Loader2 size={12} className="animate-spin" />}
                ทดสอบการเชื่อมต่อ
              </button>
            </div>
          </div>

          {/* Base URL */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-ink dark:text-ink-dark">
              Endpoint Base URL (HTTPS)
            </label>
            {activeNonGemini === "custom" ? (
              <input
                type="url"
                value={settings.customBaseUrl}
                onChange={(e) => handleCustomBaseUrlChange(e.target.value)}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
                className="focus-ring w-full text-sm bg-transparent border border-line dark:border-line-dark rounded px-3 py-1.5 text-ink dark:text-ink-dark font-mono"
              />
            ) : (
              <div className="text-xs font-mono text-ink-soft dark:text-ink-dark/70 bg-ink/5 dark:bg-white/5 border border-line dark:border-line-dark rounded px-3 py-2">
                {activeMeta.defaultBaseUrl}
              </div>
            )}
          </div>

          {/* Model Name + Suggested Chips + Live Model Fetch */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-xs font-medium text-ink dark:text-ink-dark">
                Model ID
              </label>
              {activeMeta.supportsModelList && (
                <button
                  type="button"
                  onClick={handleFetchModels}
                  disabled={loadingModels}
                  className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] text-ai-700 dark:text-ai-200 hover:underline disabled:opacity-50"
                >
                  {loadingModels ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <RefreshCw size={11} />
                  )}
                  โหลดรายชื่อโมเดล
                </button>
              )}
            </div>

            <input
              type="text"
              value={settings.models[activeNonGemini]}
              onChange={(e) => handleModelChange(activeNonGemini, e.target.value)}
              placeholder={activeMeta.defaultModel || "เช่น gpt-4o-mini"}
              spellCheck={false}
              className="focus-ring w-full text-sm bg-transparent border border-line dark:border-line-dark rounded px-3 py-1.5 text-ink dark:text-ink-dark font-mono"
            />

            {fetchedModels.length > 0 && (
              <select
                value={
                  fetchedModels.includes(settings.models[activeNonGemini])
                    ? settings.models[activeNonGemini]
                    : ""
                }
                onChange={(e) => {
                  if (e.target.value) handleModelChange(activeNonGemini, e.target.value);
                }}
                className="focus-ring w-full text-xs bg-paper dark:bg-paper-dark border border-line dark:border-line-dark rounded px-2.5 py-1.5 text-ink dark:text-ink-dark font-mono"
              >
                <option value="">-- เลือกจากโมเดลที่โหลดมา ({fetchedModels.length}) --</option>
                {fetchedModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            )}

            {activeMeta.suggestedModels.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {activeMeta.suggestedModels.map((modelId) => {
                  const isSelected = settings.models[activeNonGemini] === modelId;
                  return (
                    <button
                      key={modelId}
                      type="button"
                      onClick={() => handleModelChange(activeNonGemini, modelId)}
                      className={`kotoba-btn focus-ring text-[11px] font-mono rounded-full border px-2.5 py-0.5 ${
                        isSelected
                          ? "border-ai-600 bg-ai-600/10 text-ai-700 dark:text-ai-200"
                          : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-400"
                      }`}
                    >
                      {modelId}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* API Key Input (Write-Only DPAPI in Electron, Env Instructions in Web Dev) */}
          <div className="pt-3 border-t border-line dark:border-line-dark space-y-2">
            <p className="text-xs text-ink-soft dark:text-ink-dark/60">
              สถานะ API Key:{" "}
              <span
                className={
                  activeKeyStatus.configured
                    ? "font-medium text-emerald-700 dark:text-emerald-300"
                    : "font-medium text-vermilion"
                }
              >
                {activeKeyStatus.configured
                  ? `พร้อมใช้งาน (${KEY_SOURCE_LABEL[activeKeyStatus.source]})`
                  : "ยังไม่ได้ตั้งค่า"}
              </span>
            </p>

            {desktop ? (
              <>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={cloudKeyInput}
                    onChange={(e) => setCloudKeyInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.nativeEvent.isComposing &&
                        !cloudKeyBusy &&
                        cloudKeyInput.trim()
                      ) {
                        e.preventDefault();
                        void handleSaveCloudKey();
                      }
                    }}
                    placeholder={
                      activeKeyStatus.configured
                        ? "ใส่คีย์ใหม่เพื่อแทนที่คีย์เดิม"
                        : activeMeta.apiKeyPlaceholder
                    }
                    autoComplete="off"
                    spellCheck={false}
                    className="focus-ring flex-1 min-w-0 text-sm bg-transparent border border-line dark:border-line-dark rounded px-3 py-1.5 text-ink dark:text-ink-dark font-mono"
                  />
                  <button
                    type="button"
                    onClick={handleSaveCloudKey}
                    disabled={cloudKeyBusy || !cloudKeyInput.trim()}
                    className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1.5 disabled:opacity-50"
                  >
                    {cloudKeyBusy && <Loader2 size={13} className="animate-spin" />} Save
                  </button>
                  {activeKeyStatus.source === "saved" && (
                    <button
                      type="button"
                      onClick={handleRemoveCloudKey}
                      disabled={cloudKeyBusy}
                      className="kotoba-btn focus-ring text-xs text-vermilion border border-vermilion/40 rounded px-3 py-1.5 hover:bg-vermilion/10 disabled:opacity-50"
                    >
                      Remove
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-ink-soft dark:text-ink-dark/45">
                  คีย์ถูกเข้ารหัสด้วย Windows DPAPI ในโฟลเดอร์ข้อมูลผู้ใช้เท่านั้น ไม่เก็บใน localStorage และไม่ถูกส่งกลับมาแสดงในหน้านี้
                </p>
              </>
            ) : (
              <p className="text-xs text-ink-soft dark:text-ink-dark/55">
                โหมดเบราว์เซอร์/นักพัฒนา: ตั้งค่าตัวแปร{" "}
                <code className="font-mono">{activeMeta.standardEnvVar}=...</code> ใน{" "}
                <code className="font-mono">.env.local</code> ฝั่งเซิร์ฟเวอร์ (ไม่เก็บคีย์บนเบราว์เซอร์)
              </p>
            )}

            {cloudKeyMessage && (
              <p
                className={`text-xs ${
                  cloudKeyMessage.ok ? "text-ai-600 dark:text-ai-300" : "text-vermilion"
                }`}
              >
                {cloudKeyMessage.text}
              </p>
            )}
          </div>

          {testResult && (
            <div
              className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
                testResult.ok
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-vermilion/30 bg-vermilion/10 text-vermilion"
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 size={14} className="shrink-0 mt-0.5" />
              ) : (
                <WifiOff size={14} className="shrink-0 mt-0.5" />
              )}
              <span>{testResult.text}</span>
            </div>
          )}

          {/* OCR Compatibility Advisory */}
          {desktop && !desktop.apiKeyConfigured && ocrEngine !== "windows" && (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200 space-y-2">
              <p>
                <strong>หมายเหตุด้าน OCR:</strong> {activeMeta.badgeLabel} ใช้สำหรับการแปลข้อความและวิเคราะห์คำศัพท์
                หากไม่ได้ตั้งค่า Gemini Key แนะนำให้สลับ OCR Engine เป็น <strong>Windows OCR</strong> (ออฟไลน์ 0 Quota)
                เพื่ออ่านภาพหน้าจอแล้วแปลต่อด้วย {activeMeta.badgeLabel}
              </p>
              <button
                type="button"
                onClick={onSwitchToWindowsOcr}
                className="kotoba-btn focus-ring text-xs font-medium bg-amber-600 hover:bg-amber-700 text-white rounded px-2.5 py-1"
              >
                สลับ OCR เป็น Windows OCR
              </button>
            </div>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
