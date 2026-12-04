"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Wifi,
  WifiOff,
  Loader2,
  AlertTriangle,
  Monitor,
  FolderOpen,
  KeyRound,
  Info,
} from "lucide-react";
import { SourceLanguage } from "@/lib/types";
import { getSettings, saveSettings, clearAllData, clearTranslationCache } from "@/lib/storage";
import PersonalizationPanel from "./settings/PersonalizationPanel";
import MotionSettings from "./settings/MotionSettings";

type ApiStatus = "checking" | "connected" | "disconnected";

const KEY_SOURCE_LABEL: Record<DesktopStatus["apiKeySource"], string> = {
  saved: "บันทึกไว้ในเครื่องนี้ (เข้ารหัส)",
  environment: "ตัวแปรระบบ GEMINI_API_KEY",
  "env-file": ".env.local (โหมดนักพัฒนา)",
  none: "ยังไม่ได้ตั้งค่า",
};

const MODE_LABEL: Record<DesktopStatus["mode"], string> = {
  production: "Installed (Production)",
  portable: "Portable",
  preview: "Preview",
  development: "Development",
};

interface SettingsPanelProps {
  mode?: "page" | "popup";
}

export default function SettingsPanel({ mode = "page" }: SettingsPanelProps) {
  const [defaultLanguage, setDefaultLanguage] = useState<SourceLanguage>("Japanese");
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");
  const [confirmClear, setConfirmClear] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [cacheCleared, setCacheCleared] = useState(false);
  const [canClearOcrCache, setCanClearOcrCache] = useState(false);
  const [confirmClearOcrCache, setConfirmClearOcrCache] = useState(false);
  const [clearingOcrCache, setClearingOcrCache] = useState(false);
  const [ocrCacheMessage, setOcrCacheMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Desktop (Electron) runtime & version state
  const [desktop, setDesktop] = useState<DesktopStatus | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMessage, setKeyMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [ocrEngine, setOcrEngine] = useState<DesktopOcrEngine>("gemini");
  const [winOcrStatus, setWinOcrStatus] = useState<DesktopWindowsOcrStatus | null>(null);

  const statusAbortRef = useRef<AbortController | null>(null);
  const clearedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cacheClearedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ocrCacheMsgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

  const checkStatus = useCallback(async () => {
    statusAbortRef.current?.abort();
    const controller = new AbortController();
    statusAbortRef.current = controller;

    setApiStatus("checking");
    try {
      const res = await fetch("/api/status", { signal: controller.signal });
      const data = await res.json();
      if (!isMountedRef.current || controller.signal.aborted) return;
      setApiStatus(data.connected ? "connected" : "disconnected");
    } catch {
      if (!isMountedRef.current || controller.signal.aborted) return;
      setApiStatus("disconnected");
    } finally {
      if (statusAbortRef.current === controller) {
        statusAbortRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    setDefaultLanguage(getSettings().defaultLanguage);
    setCanClearOcrCache(typeof window !== "undefined" && typeof window.electronAPI?.clearOcrCache === "function");
    checkStatus();

    window.electronAPI?.getAppVersion().then((v) => {
      if (isMountedRef.current && v) setAppVersion(v);
    });
    window.electronAPI?.getDesktopStatus().then((s) => {
      if (!isMountedRef.current) return;
      setDesktop(s);
      if (s?.version) setAppVersion((prev) => prev ?? s.version);
    }).catch(() => {});
    window.electronAPI?.getSettings().then((ds) => {
      if (!isMountedRef.current || !ds) return;
      if (ds.ocrEngine === "auto" || ds.ocrEngine === "windows" || ds.ocrEngine === "gemini") {
        setOcrEngine(ds.ocrEngine);
      }
    }).catch(() => {});
    window.electronAPI?.getWindowsOcrStatus().then((status) => {
      if (!isMountedRef.current) return;
      setWinOcrStatus(status);
    }).catch(() => {});

    return () => {
      isMountedRef.current = false;
      statusAbortRef.current?.abort();
      statusAbortRef.current = null;
      if (clearedTimerRef.current) {
        clearTimeout(clearedTimerRef.current);
        clearedTimerRef.current = null;
      }
      if (cacheClearedTimerRef.current) {
        clearTimeout(cacheClearedTimerRef.current);
        cacheClearedTimerRef.current = null;
      }
      if (ocrCacheMsgTimerRef.current) {
        clearTimeout(ocrCacheMsgTimerRef.current);
        ocrCacheMsgTimerRef.current = null;
      }
    };
  }, [checkStatus]);

  async function saveApiKey() {
    if (!window.electronAPI || !keyInput.trim()) return;
    setKeyBusy(true);
    setKeyMessage(null);
    const res = await window.electronAPI.setGeminiApiKey(keyInput.trim());
    if (!isMountedRef.current) return;
    setKeyBusy(false);
    if (res.ok) {
      setKeyInput("");
      if (res.status) setDesktop(res.status);
      setKeyMessage({ ok: true, text: "บันทึก API Key แล้ว" });
      checkStatus();
    } else {
      setKeyMessage({ ok: false, text: res.error || "บันทึกไม่สำเร็จ" });
    }
  }

  async function removeApiKey() {
    if (!window.electronAPI) return;
    setKeyBusy(true);
    setKeyMessage(null);
    const res = await window.electronAPI.clearGeminiApiKey();
    if (!isMountedRef.current) return;
    setKeyBusy(false);
    if (res.status) setDesktop(res.status);
    setKeyMessage(
      res.ok
        ? { ok: true, text: "ลบ API Key ที่บันทึกไว้แล้ว" }
        : { ok: false, text: res.error || "ลบไม่สำเร็จ" }
    );
    checkStatus();
  }

  function setLanguage(lang: SourceLanguage) {
    setDefaultLanguage(lang);
    // Read latest settings so changing defaultLanguage never overwrites theme mode.
    const current = getSettings();
    saveSettings({ ...current, defaultLanguage: lang });
    if (window.electronAPI?.saveSettings) {
      void window.electronAPI.saveSettings({ defaultLanguage: lang }).catch(() => {});
    }
  }

  function handleOcrEngineChange(nextEngine: DesktopOcrEngine) {
    setOcrEngine(nextEngine);
    if (window.electronAPI?.saveSettings) {
      void window.electronAPI.saveSettings({ ocrEngine: nextEngine }).catch(() => {});
    }
  }

  function handleClearData() {
    clearAllData();
    setConfirmClear(false);
    setCleared(true);
    if (clearedTimerRef.current) clearTimeout(clearedTimerRef.current);
    clearedTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setCleared(false);
      clearedTimerRef.current = null;
    }, 2500);
  }

  function handleClearTranslationCache() {
    clearTranslationCache();
    setConfirmClearCache(false);
    setCacheCleared(true);
    if (cacheClearedTimerRef.current) clearTimeout(cacheClearedTimerRef.current);
    cacheClearedTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setCacheCleared(false);
      cacheClearedTimerRef.current = null;
    }, 2500);
  }

  async function handleClearOcrCache() {
    if (!window.electronAPI?.clearOcrCache || clearingOcrCache) return;
    setClearingOcrCache(true);
    setOcrCacheMessage(null);
    try {
      const res = await window.electronAPI.clearOcrCache();
      if (!isMountedRef.current) return;
      setConfirmClearOcrCache(false);
      setOcrCacheMessage(
        res?.ok
          ? { ok: true, text: "ล้างแคชภาพ OCR เรียบร้อยแล้ว" }
          : { ok: false, text: res?.error || "ล้างแคชภาพ OCR ไม่สำเร็จ" }
      );
    } catch {
      if (!isMountedRef.current) return;
      setConfirmClearOcrCache(false);
      setOcrCacheMessage({ ok: false, text: "ล้างแคชภาพ OCR ไม่สำเร็จ" });
    } finally {
      if (isMountedRef.current) {
        setClearingOcrCache(false);
        if (ocrCacheMsgTimerRef.current) clearTimeout(ocrCacheMsgTimerRef.current);
        ocrCacheMsgTimerRef.current = setTimeout(() => {
          if (isMountedRef.current) setOcrCacheMessage(null);
          ocrCacheMsgTimerRef.current = null;
        }, 2500);
      }
    }
  }

  const sectionSpacing = mode === "popup" ? "mb-6" : "mb-8";

  return (
    <>
      {mode === "page" && (
        <header className="mb-8">
          <h1 className="font-display text-2xl text-ink dark:text-ink-dark">Settings</h1>
        </header>
      )}

      <section className={sectionSpacing}>
        <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          ภาษาเริ่มต้น
        </h2>
        <div className="flex gap-2">
          {(["Japanese", "English"] as const).map((lang) => (
            <button
              key={lang}
              type="button"
              onClick={() => setLanguage(lang)}
              className={`kotoba-btn focus-ring text-sm font-medium rounded-full px-4 py-2 border ${
                defaultLanguage === lang
                  ? "bg-ai-600 border-ai-600 text-white"
                  : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
              }`}
            >
              {lang}
            </button>
          ))}
        </div>
      </section>

      <section className={sectionSpacing}>
        <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          Personalization
        </h2>
        <PersonalizationPanel />
      </section>

      <section className={sectionSpacing}>
        <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          Motion &amp; Animation
        </h2>
        <MotionSettings />
      </section>

      <section className={sectionSpacing}>
        <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          Gemini API Configuration
        </h2>
        <div className="border border-line dark:border-line-dark rounded-lg p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm min-w-0">
              {apiStatus === "checking" && (
                <>
                  <Loader2 size={15} className="animate-spin shrink-0 text-ink-soft dark:text-ink-dark/50" />
                  <span className="text-ink-soft dark:text-ink-dark/60">กำลังตรวจสอบการเชื่อมต่อ...</span>
                </>
              )}
              {apiStatus === "connected" && (
                <>
                  <Wifi size={15} className="shrink-0 text-ai-600 dark:text-ai-300" />
                  <span className="text-ink dark:text-ink-dark">เชื่อมต่อ Gemini API สำเร็จ</span>
                </>
              )}
              {apiStatus === "disconnected" && (
                <>
                  <WifiOff size={15} className="shrink-0 text-vermilion" />
                  <span className="text-vermilion">ไม่สามารถเชื่อมต่อ Gemini API ได้</span>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={checkStatus}
              className="kotoba-btn focus-ring shrink-0 text-xs text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20"
            >
              Recheck
            </button>
          </div>
          <p className="text-xs text-ink-soft dark:text-ink-dark/40 mt-3">
            {desktop ? (
              <>
                API Key: <code className="font-mono">••••••••••••</code> — แหล่งที่มา:{" "}
                {KEY_SOURCE_LABEL[desktop.apiKeySource]}
              </>
            ) : (
              <>
                API Key: <code className="font-mono">GEMINI_API_KEY=••••••••••••</code> (ตั้งค่าใน{" "}
                <code className="font-mono">.env.local</code> ฝั่งเซิร์ฟเวอร์เท่านั้น ไม่แสดงค่าจริงในหน้านี้)
              </>
            )}
          </p>

          {desktop && (
            <div className="mt-4 pt-4 border-t border-line dark:border-line-dark">
              <label className="flex items-center gap-1.5 text-xs font-medium text-ink dark:text-ink-dark mb-2">
                <KeyRound size={13} /> ตั้งค่า Gemini API Key สำหรับโปรแกรมนี้
              </label>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder={
                    desktop.apiKeyConfigured
                      ? "ใส่คีย์ใหม่เพื่อแทนที่คีย์เดิม"
                      : "วาง API Key จาก Google AI Studio"
                  }
                  autoComplete="off"
                  spellCheck={false}
                  className="focus-ring flex-1 min-w-0 text-sm bg-transparent border border-line dark:border-line-dark rounded px-3 py-1.5 text-ink dark:text-ink-dark font-mono"
                />
                <button
                  type="button"
                  onClick={saveApiKey}
                  disabled={keyBusy || !keyInput.trim()}
                  className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1.5 disabled:opacity-50"
                >
                  {keyBusy && <Loader2 size={13} className="animate-spin" />} Save
                </button>
                {desktop.apiKeySource === "saved" && (
                  <button
                    type="button"
                    onClick={removeApiKey}
                    disabled={keyBusy}
                    className="kotoba-btn focus-ring text-xs text-vermilion border border-vermilion/40 rounded px-3 py-1.5 hover:bg-vermilion/10 disabled:opacity-50"
                  >
                    Remove
                  </button>
                )}
              </div>
              {keyMessage && (
                <p
                  className={`text-xs mt-2 ${
                    keyMessage.ok ? "text-ai-600 dark:text-ai-300" : "text-vermilion"
                  }`}
                >
                  {keyMessage.text}
                </p>
              )}
              <p className="text-[11px] text-ink-soft dark:text-ink-dark/40 mt-2">
                คีย์ถูกเข้ารหัสด้วย Windows และเก็บไว้ในโฟลเดอร์ข้อมูลผู้ใช้เท่านั้น ไม่ถูกส่งกลับมาแสดงในหน้านี้
              </p>
            </div>
          )}
        </div>
      </section>

      {desktop && (
        <section className={sectionSpacing}>
          <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
            Desktop App
          </h2>
          <div className="border border-line dark:border-line-dark rounded-lg p-4 space-y-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2 text-ink dark:text-ink-dark">
                <Monitor size={15} className="shrink-0 text-ai-600 dark:text-ai-300" /> Text Extractor Shortcut
              </span>
              <span
                className={`text-xs font-mono ${
                  desktop.shortcutRegistered
                    ? "text-ink-soft dark:text-ink-dark/60"
                    : "text-vermilion"
                }`}
              >
                {desktop.shortcut.replace("CommandOrControl", "Ctrl")}
                {desktop.shortcutRegistered ? " ✓" : " (ถูกโปรแกรมอื่นใช้งานอยู่)"}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-ink dark:text-ink-dark shrink-0">ที่เก็บข้อมูลผู้ใช้</span>
              <button
                type="button"
                onClick={() => window.electronAPI?.openUserDataFolder()}
                title={desktop.userDataPath}
                className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs text-ai-700 dark:text-ai-200 rounded px-1.5 py-0.5 min-w-0"
              >
                <FolderOpen size={13} className="kotoba-icon-lift shrink-0" />
                <span className="truncate font-mono">{desktop.userDataPath}</span>
              </button>
            </div>

            <div className="pt-3 border-t border-line dark:border-line-dark space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-ink dark:text-ink-dark font-medium">OCR Engine</span>
                <span className="text-[11px] text-ink-soft dark:text-ink-dark/50">
                  {ocrEngine === "gemini"
                    ? "แนะนำ: แม่นยำสูงสุด (แยก きよう/きょ, つ/っ)"
                    : ocrEngine === "auto"
                      ? "Windows OCR เร็วพิเศษ → Gemini fallback"
                      : "Windows OCR เท่านั้น (0 Quota)"}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: "gemini", label: "Gemini AI" },
                    { id: "auto", label: "Auto (Hybrid)" },
                    { id: "windows", label: "Windows OCR" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleOcrEngineChange(opt.id)}
                    className={`kotoba-btn focus-ring rounded-md border px-2 py-1.5 text-xs font-medium ${
                      ocrEngine === opt.id
                        ? "border-ai-600 bg-ai-600 text-white"
                        : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70 hover:border-ai-300"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {winOcrStatus && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-ink-soft dark:text-ink-dark/50">Windows Language Packs:</span>
                    {[
                      { label: "ja-JP", ok: winOcrStatus.hasJapanese },
                      { label: "en-US", ok: winOcrStatus.hasEnglish },
                      { label: "th-TH", ok: winOcrStatus.hasThai },
                    ].map((pack) => (
                      <span
                        key={pack.label}
                        className={`px-1.5 py-0.5 rounded font-mono border ${
                          pack.ok
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : "border-line dark:border-line-dark text-ink-soft/70 dark:text-ink-dark/40"
                        }`}
                      >
                        {pack.label} {pack.ok ? "✓" : "–"}
                      </span>
                    ))}
                  </div>
                  {!winOcrStatus.hasJapanese && winOcrStatus.supported && (
                    <p className="text-[11px] text-ink-soft dark:text-ink-dark/50 leading-relaxed">
                      หากต้องการอ่านภาษาญี่ปุ่นแบบ Local เร็วพิเศษ ให้ติดตั้งชุดภาษาญี่ปุ่นที่ Windows Settings → Time &amp; language → Language &amp; region → Add Japanese (โหมด Auto จะใช้ Gemini อัตโนมัติระหว่างนี้)
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      <section className={sectionSpacing}>
        <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          About Kotoba
        </h2>
        <div className="border border-line dark:border-line-dark rounded-lg p-4 space-y-2 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 font-medium text-ink dark:text-ink-dark">
              <Info size={15} className="shrink-0 text-ai-600 dark:text-ai-300" />
              Kotoba — Japanese &amp; English Translator
            </span>
            {appVersion && (
              <span className="text-xs font-mono shrink-0 px-2.5 py-0.5 rounded-full bg-ai-50 dark:bg-ai-700/30 text-ai-700 dark:text-ai-200 border border-ai-200 dark:border-ai-600">
                v{appVersion}
              </span>
            )}
          </div>
          <p className="text-xs text-ink-soft dark:text-ink-dark/50">
            {appVersion ? `Version v${appVersion}` : "Desktop / Web Application"}
            {desktop ? ` · ${MODE_LABEL[desktop.mode]}` : ""}
            {" · "}ข้อมูลผู้ใช้แยกตามโปรไฟล์และจะไม่ถูกลบเมื่ออัปเดตหรือติดตั้งโปรแกรมใหม่
          </p>
        </div>
      </section>

      <section>
        <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          Data
        </h2>
        <div className="border border-line dark:border-line-dark rounded-lg p-4 mb-3">
          <p className="text-sm text-ink dark:text-ink-dark">
            แคชคำแปลบนเครื่อง
          </p>
          <p className="text-xs text-ink-soft dark:text-ink-dark/50 mt-1">
            แคชนี้เก็บข้อความและผลคำแปลที่ผ่านมาไว้ในเครื่องนี้เท่านั้น เพื่อลดการใช้โควตาเมื่อแปลข้อความเดิมซ้ำ
          </p>
          {!confirmClearCache ? (
            <button
              type="button"
              onClick={() => setConfirmClearCache(true)}
              className="kotoba-btn focus-ring mt-3 text-sm font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-4 py-2 hover:bg-ai-50 dark:hover:bg-ai-700/20"
            >
              ล้างแคชคำแปล
            </button>
          ) : (
            <div className="kotoba-reveal mt-3 flex items-center gap-2 bg-ai-50/70 dark:bg-ai-700/20 rounded px-3 py-2.5">
              <AlertTriangle size={15} className="text-ai-600 dark:text-ai-300 shrink-0" />
              <span className="text-sm text-ink dark:text-ink-dark flex-1">
                ยืนยันการล้างแคชคำแปล?
              </span>
              <button
                type="button"
                onClick={handleClearTranslationCache}
                className="kotoba-btn focus-ring text-xs font-medium bg-ai-600 text-white rounded px-3 py-1.5 hover:bg-ai-700"
              >
                ยืนยัน
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearCache(false)}
                className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 rounded px-2 py-1.5"
              >
                ยกเลิก
              </button>
            </div>
          )}
          {cacheCleared && (
            <p className="mt-2 text-xs text-ai-600 dark:text-ai-300">ล้างแคชคำแปลเรียบร้อยแล้ว</p>
          )}
        </div>
        {canClearOcrCache && (
          <div className="border border-line dark:border-line-dark rounded-lg p-4 mb-3">
            <p className="text-sm text-ink dark:text-ink-dark">
              แคชภาพ OCR บนเครื่อง
            </p>
            <p className="text-xs text-ink-soft dark:text-ink-dark/50 mt-1">
              แคชนี้เก็บข้อความที่อ่านจากภาพ OCR ไว้ในเครื่องนี้เท่านั้น เพื่อลดการใช้โควตาเมื่อจับภาพเดิมซ้ำ
            </p>
            {!confirmClearOcrCache ? (
              <button
                type="button"
                onClick={() => setConfirmClearOcrCache(true)}
                className="kotoba-btn focus-ring mt-3 text-sm font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-4 py-2 hover:bg-ai-50 dark:hover:bg-ai-700/20"
              >
                ล้างแคชภาพ OCR
              </button>
            ) : (
              <div className="kotoba-reveal mt-3 flex items-center gap-2 bg-ai-50/70 dark:bg-ai-700/20 rounded px-3 py-2.5">
                <AlertTriangle size={15} className="text-ai-600 dark:text-ai-300 shrink-0" />
                <span className="text-sm text-ink dark:text-ink-dark flex-1">
                  ยืนยันการล้างแคชภาพ OCR?
                </span>
                <button
                  type="button"
                  disabled={clearingOcrCache}
                  onClick={() => void handleClearOcrCache()}
                  className="kotoba-btn focus-ring text-xs font-medium bg-ai-600 text-white rounded px-3 py-1.5 hover:bg-ai-700 disabled:opacity-50"
                >
                  ยืนยัน
                </button>
                <button
                  type="button"
                  disabled={clearingOcrCache}
                  onClick={() => setConfirmClearOcrCache(false)}
                  className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 rounded px-2 py-1.5 disabled:opacity-50"
                >
                  ยกเลิก
                </button>
              </div>
            )}
            {ocrCacheMessage && (
              <p
                className={`mt-2 text-xs ${
                  ocrCacheMessage.ok ? "text-ai-600 dark:text-ai-300" : "text-vermilion"
                }`}
              >
                {ocrCacheMessage.text}
              </p>
            )}
          </div>
        )}
        <div className="border border-vermilion/30 rounded-lg p-4">
          <p className="text-sm text-ink dark:text-ink-dark">
            ล้างข้อมูลคำศัพท์ ข้อความที่บันทึก และ Flashcards ทั้งหมด
          </p>
          <p className="text-xs text-ink-soft dark:text-ink-dark/50 mt-1">
            การกระทำนี้ไม่สามารถย้อนกลับได้
          </p>
          {!confirmClear ? (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="kotoba-btn focus-ring mt-3 text-sm font-medium text-vermilion border border-vermilion/40 rounded px-4 py-2 hover:bg-vermilion/10"
            >
              Clear All Data
            </button>
          ) : (
            <div className="kotoba-reveal mt-3 flex items-center gap-2 bg-vermilion/10 rounded px-3 py-2.5">
              <AlertTriangle size={15} className="text-vermilion shrink-0" />
              <span className="text-sm text-ink dark:text-ink-dark flex-1">
                ยืนยันการลบข้อมูลทั้งหมด?
              </span>
              <button
                type="button"
                onClick={handleClearData}
                className="kotoba-btn focus-ring text-xs font-medium bg-vermilion text-white rounded px-3 py-1.5 hover:opacity-90"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 rounded px-2 py-1.5"
              >
                Cancel
              </button>
            </div>
          )}
          {cleared && (
            <p className="mt-2 text-xs text-ai-600 dark:text-ai-300">ล้างข้อมูลเรียบร้อยแล้ว</p>
          )}
        </div>
      </section>
    </>
  );
}
