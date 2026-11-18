"use client";

import { useEffect, useState } from "react";
import { Sun, Moon, Wifi, WifiOff, Loader2, AlertTriangle, Monitor, FolderOpen, KeyRound, Info } from "lucide-react";
import { AppSettings } from "@/lib/types";
import { getSettings, saveSettings, clearAllData } from "@/lib/storage";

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

export default function SettingsPage() {
  const [settings, setSettings] = useState<AppSettings>({ defaultLanguage: "Japanese", theme: "light" });
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");
  const [confirmClear, setConfirmClear] = useState(false);
  const [cleared, setCleared] = useState(false);

  // Desktop (Electron) runtime & version state
  const [desktop, setDesktop] = useState<DesktopStatus | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMessage, setKeyMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setSettings(getSettings());
    checkStatus();
    window.electronAPI?.getAppVersion().then((v) => {
      if (v) setAppVersion(v);
    });
    window.electronAPI?.getDesktopStatus().then((s) => {
      setDesktop(s);
      if (s?.version) setAppVersion((prev) => prev ?? s.version);
    });
  }, []);

  async function saveApiKey() {
    if (!window.electronAPI || !keyInput.trim()) return;
    setKeyBusy(true);
    setKeyMessage(null);
    const res = await window.electronAPI.setGeminiApiKey(keyInput.trim());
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
    setKeyBusy(false);
    if (res.status) setDesktop(res.status);
    setKeyMessage(res.ok ? { ok: true, text: "ลบ API Key ที่บันทึกไว้แล้ว" } : { ok: false, text: res.error || "ลบไม่สำเร็จ" });
    checkStatus();
  }

  async function checkStatus() {
    setApiStatus("checking");
    try {
      const res = await fetch("/api/status");
      const data = await res.json();
      setApiStatus(data.connected ? "connected" : "disconnected");
    } catch {
      setApiStatus("disconnected");
    }
  }

  function persist(next: AppSettings) {
    setSettings(next);
    saveSettings(next);
  }

  function setLanguage(lang: AppSettings["defaultLanguage"]) {
    persist({ ...settings, defaultLanguage: lang });
  }

  function setTheme(theme: AppSettings["theme"]) {
    persist({ ...settings, theme });
    document.documentElement.classList.toggle("dark", theme === "dark");
  }

  function handleClearData() {
    clearAllData();
    setConfirmClear(false);
    setCleared(true);
    setTimeout(() => setCleared(false), 2500);
  }

  return (
    <div className="max-w-2xl mx-auto px-5 sm:px-8 py-8 sm:py-10">
      <header className="mb-8">
        <h1 className="font-display text-2xl text-ink dark:text-ink-dark">Settings</h1>
      </header>

      <section className="mb-8">
        <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          ภาษาเริ่มต้น
        </h2>
        <div className="flex gap-2">
          {(["Japanese", "English"] as const).map((lang) => (
            <button
              key={lang}
              onClick={() => setLanguage(lang)}
              className={`focus-ring text-sm font-medium rounded-full px-4 py-2 border transition-colors ${
                settings.defaultLanguage === lang
                  ? "bg-ai-600 border-ai-600 text-white"
                  : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
              }`}
            >
              {lang}
            </button>
          ))}
        </div>
      </section>

      <section className="mb-8">
        <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">Theme</h2>
        <div className="flex gap-2">
          <button
            onClick={() => setTheme("light")}
            className={`focus-ring inline-flex items-center gap-1.5 text-sm font-medium rounded-full px-4 py-2 border transition-colors ${
              settings.theme === "light"
                ? "bg-ai-600 border-ai-600 text-white"
                : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
            }`}
          >
            <Sun size={14} /> Light
          </button>
          <button
            onClick={() => setTheme("dark")}
            className={`focus-ring inline-flex items-center gap-1.5 text-sm font-medium rounded-full px-4 py-2 border transition-colors ${
              settings.theme === "dark"
                ? "bg-ai-600 border-ai-600 text-white"
                : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
            }`}
          >
            <Moon size={14} /> Dark
          </button>
        </div>
      </section>

      <section className="mb-8">
        <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          Gemini API Configuration
        </h2>
        <div className="border border-line dark:border-line-dark rounded-lg p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm">
              {apiStatus === "checking" && (
                <>
                  <Loader2 size={15} className="animate-spin text-ink-soft dark:text-ink-dark/50" />
                  <span className="text-ink-soft dark:text-ink-dark/60">กำลังตรวจสอบการเชื่อมต่อ...</span>
                </>
              )}
              {apiStatus === "connected" && (
                <>
                  <Wifi size={15} className="text-ai-600 dark:text-ai-300" />
                  <span className="text-ink dark:text-ink-dark">เชื่อมต่อ Gemini API สำเร็จ</span>
                </>
              )}
              {apiStatus === "disconnected" && (
                <>
                  <WifiOff size={15} className="text-vermilion" />
                  <span className="text-vermilion">ไม่สามารถเชื่อมต่อ Gemini API ได้</span>
                </>
              )}
            </div>
            <button
              onClick={checkStatus}
              className="focus-ring text-xs text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20"
            >
              Recheck
            </button>
          </div>
          <p className="text-xs text-ink-soft dark:text-ink-dark/40 mt-3">
            {desktop ? (
              <>
                API Key: <code className="font-mono">••••••••••••</code> — แหล่งที่มา: {KEY_SOURCE_LABEL[desktop.apiKeySource]}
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
                  placeholder={desktop.apiKeyConfigured ? "ใส่คีย์ใหม่เพื่อแทนที่คีย์เดิม" : "วาง API Key จาก Google AI Studio"}
                  autoComplete="off"
                  spellCheck={false}
                  className="focus-ring flex-1 min-w-0 text-sm bg-transparent border border-line dark:border-line-dark rounded px-3 py-1.5 text-ink dark:text-ink-dark font-mono"
                />
                <button
                  onClick={saveApiKey}
                  disabled={keyBusy || !keyInput.trim()}
                  className="focus-ring inline-flex items-center gap-1.5 text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1.5 disabled:opacity-50"
                >
                  {keyBusy && <Loader2 size={13} className="animate-spin" />} Save
                </button>
                {desktop.apiKeySource === "saved" && (
                  <button
                    onClick={removeApiKey}
                    disabled={keyBusy}
                    className="focus-ring text-xs text-vermilion border border-vermilion/40 rounded px-3 py-1.5 hover:bg-vermilion/10 disabled:opacity-50"
                  >
                    Remove
                  </button>
                )}
              </div>
              {keyMessage && (
                <p className={`text-xs mt-2 ${keyMessage.ok ? "text-ai-600 dark:text-ai-300" : "text-vermilion"}`}>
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
        <section className="mb-8">
          <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">Desktop App</h2>
          <div className="border border-line dark:border-line-dark rounded-lg p-4 space-y-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2 text-ink dark:text-ink-dark">
                <Monitor size={15} className="text-ai-600 dark:text-ai-300" /> Text Extractor Shortcut
              </span>
              <span className={`text-xs font-mono ${desktop.shortcutRegistered ? "text-ink-soft dark:text-ink-dark/60" : "text-vermilion"}`}>
                {desktop.shortcut.replace("CommandOrControl", "Ctrl")}
                {desktop.shortcutRegistered ? " ✓" : " (ถูกโปรแกรมอื่นใช้งานอยู่)"}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-ink dark:text-ink-dark shrink-0">ที่เก็บข้อมูลผู้ใช้</span>
              <button
                onClick={() => window.electronAPI?.openUserDataFolder()}
                title={desktop.userDataPath}
                className="focus-ring inline-flex items-center gap-1.5 text-xs text-ai-700 dark:text-ai-200 min-w-0"
              >
                <FolderOpen size={13} className="shrink-0" />
                <span className="truncate font-mono">{desktop.userDataPath}</span>
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="mb-8">
        <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          About Kotoba
        </h2>
        <div className="border border-line dark:border-line-dark rounded-lg p-4 space-y-2 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 font-medium text-ink dark:text-ink-dark">
              <Info size={15} className="text-ai-600 dark:text-ai-300" />
              Kotoba — Japanese &amp; English Translator
            </span>
            {appVersion && (
              <span className="text-xs font-mono px-2.5 py-0.5 rounded-full bg-ai-50 dark:bg-ai-700/30 text-ai-700 dark:text-ai-200 border border-ai-200 dark:border-ai-600">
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
        <div className="border border-vermilion/30 rounded-lg p-4">
          <p className="text-sm text-ink dark:text-ink-dark">ล้างข้อมูลคำศัพท์ ข้อความที่บันทึก และ Flashcards ทั้งหมด</p>
          <p className="text-xs text-ink-soft dark:text-ink-dark/50 mt-1">การกระทำนี้ไม่สามารถย้อนกลับได้</p>
          {!confirmClear ? (
            <button
              onClick={() => setConfirmClear(true)}
              className="focus-ring mt-3 text-sm font-medium text-vermilion border border-vermilion/40 rounded px-4 py-2 hover:bg-vermilion/10"
            >
              Clear All Data
            </button>
          ) : (
            <div className="mt-3 flex items-center gap-2 bg-vermilion/10 rounded px-3 py-2.5">
              <AlertTriangle size={15} className="text-vermilion shrink-0" />
              <span className="text-sm text-ink dark:text-ink-dark flex-1">ยืนยันการลบข้อมูลทั้งหมด?</span>
              <button
                onClick={handleClearData}
                className="focus-ring text-xs font-medium bg-vermilion text-white rounded px-3 py-1.5 hover:opacity-90"
              >
                Confirm
              </button>
              <button
                onClick={() => setConfirmClear(false)}
                className="focus-ring text-xs text-ink-soft dark:text-ink-dark/60 rounded px-2 py-1.5"
              >
                Cancel
              </button>
            </div>
          )}
          {cleared && <p className="mt-2 text-xs text-ai-600 dark:text-ai-300">ล้างข้อมูลเรียบร้อยแล้ว</p>}
        </div>
      </section>
    </div>
  );
}
