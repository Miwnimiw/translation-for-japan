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
  Database,
  Download,
  Upload,
  BookOpen,
  BookMarked,
  Cpu,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  X,
} from "lucide-react";
import { SourceLanguage } from "@/lib/types";
import { getSettings, saveSettings, clearAllData } from "@/lib/storage";
import {
  TRANSLATION_CACHE_ALLOWED_MAX_ENTRIES,
  TRANSLATION_CACHE_ALLOWED_TTL_DAYS,
  type TranslationCacheConfig,
  type TranslationCacheStats,
} from "@/lib/translation-cache";
import {
  clearTranslationCacheAsync,
  exportTranslationCacheJsonAsync,
  getTranslationCacheStatsAsync,
  importTranslationCacheJsonAsync,
  saveTranslationCacheConfigAsync,
} from "@/lib/translation-cache-db";
import { clearWebOcrCacheAsync } from "@/lib/ocr-cache-db";
import { getOcrAutoCleanEnabled, setOcrAutoCleanEnabled } from "@/lib/ocr-text-cleaner";
import {
  ensureStarterSeeded,
  getDictionaryEnabled,
  getDictionaryInfoDismissed,
  getDictionaryStats,
  importDictionaryPack,
  listDictionaryPacks,
  setDictionaryEnabled,
  setDictionaryInfoDismissed,
  type DictionaryStats,
} from "@/lib/dictionary-db";
import {
  buildDictionaryImportReport,
  formatDictionaryBytes,
  formatDictionaryMegabytes,
  preflightDictionaryImport,
  type DictionaryImportReport,
} from "@/lib/dictionary-manager";
import {
  getCloudAiSettings,
  getCloudProviderDisplayName,
  type CloudProviderId,
} from "@/lib/cloud-ai-settings";
import {
  DEFAULT_LOCAL_AI_SETTINGS,
  LOCAL_AI_PRESETS,
  getLocalAiSettings,
  saveLocalAiSettings,
  shouldShowLocalAiHardwareWarning,
  type LocalAiPreset,
  type LocalAiSettings,
} from "@/lib/local-ai-settings";
import {
  readSystemHardwareInfoSafe,
  type SystemHardwareInfo,
} from "@/lib/local-ai-ui";
import {
  GUIDE_ICON_URL,
  SETTINGS_CATEGORY_GROUPS,
  SETTINGS_CATEGORY_MAP,
  type SettingsCategoryId,
} from "@/lib/settings-categories";
import PersonalizationPanel from "./settings/PersonalizationPanel";
import MotionSettings from "./settings/MotionSettings";
import CloudAiProviderSettings from "./settings/CloudAiProviderSettings";
import KeybindSettings from "./settings/KeybindSettings";
import OllamaModelDownloader from "./settings/OllamaModelDownloader";
import TranslationCacheModal from "./TranslationCacheModal";
import DictionaryManagerModal from "./DictionaryManagerModal";
import GrammarReferenceModal from "./GrammarReferenceModal";
import LocalAiHardwareModal from "./LocalAiHardwareModal";
import SettingsCategoryIcon from "./SettingsCategoryIcon";
import UserGuideView from "./UserGuideView";
import { USER_GUIDE_CONTENT } from "@/lib/user-guide-content";
import { useMotionPreferences } from "@/hooks/useMotionPreferences";

function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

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
  const { shouldAnimate } = useMotionPreferences();
  const [activeCategory, setActiveCategory] = useState<"guide" | SettingsCategoryId | null>(null);
  const [defaultLanguage, setDefaultLanguage] = useState<SourceLanguage>("Japanese");
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");
  const [apiStatusMessage, setApiStatusMessage] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [cacheStats, setCacheStats] = useState<TranslationCacheStats | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheMessage, setCacheMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [canClearOcrCache, setCanClearOcrCache] = useState(false);
  const [confirmClearOcrCache, setConfirmClearOcrCache] = useState(false);
  const [clearingOcrCache, setClearingOcrCache] = useState(false);
  const [ocrCacheMessage, setOcrCacheMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Local Dictionary state
  const [dictEnabled, setDictEnabled] = useState(true);
  const [dictInfoDismissed, setDictInfoDismissed] = useState(true);
  const [dictStats, setDictStats] = useState<DictionaryStats | null>(null);
  const [dictManagerOpen, setDictManagerOpen] = useState(false);
  const [grammarRefOpen, setGrammarRefOpen] = useState(false);
  const [dictManagerInitialTab, setDictManagerInitialTab] = useState<"installed" | "catalog">(
    "installed"
  );
  const [dictImporting, setDictImporting] = useState(false);
  const [dictImportProgress, setDictImportProgress] = useState<{ written: number; total: number } | null>(null);
  const [dictPendingCollision, setDictPendingCollision] = useState<{
    fileName: string;
    rawText: string;
    packId: string;
    packName: string;
    entryCount: number;
  } | null>(null);
  const [dictImportReport, setDictImportReport] = useState<DictionaryImportReport | null>(null);

  // Local AI (Zero-Token Mode) state
  const [localAiSettings, setLocalAiSettings] = useState<LocalAiSettings>({
    ...DEFAULT_LOCAL_AI_SETTINGS,
  });
  const [localAiUrlInput, setLocalAiUrlInput] = useState<string>(DEFAULT_LOCAL_AI_SETTINGS.baseUrl);
  const [localAiModels, setLocalAiModels] = useState<string[]>([]);
  const [localAiProbing, setLocalAiProbing] = useState(false);
  const [localAiStatusMsg, setLocalAiStatusMsg] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [localAiHardwareModal, setLocalAiHardwareModal] = useState<"confirm" | "info" | null>(
    null
  );
  const [systemHardwareInfo, setSystemHardwareInfo] = useState<SystemHardwareInfo | null>(null);

  // Desktop (Electron) runtime & version state
  const [desktop, setDesktop] = useState<DesktopStatus | null>(null);
  const [activeCloudProvider, setActiveCloudProvider] = useState<CloudProviderId>("gemini");
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMessage, setKeyMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [ocrEngine, setOcrEngine] = useState<DesktopOcrEngine>("auto");
  const [ocrAutoClean, setOcrAutoClean] = useState(true);
  const [winOcrStatus, setWinOcrStatus] = useState<DesktopWindowsOcrStatus | null>(null);

  const panelTopRef = useRef<HTMLDivElement | null>(null);
  const statusAbortRef = useRef<AbortController | null>(null);
  const clearedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cacheClearedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ocrCacheMsgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const dictImportFileInputRef = useRef<HTMLInputElement | null>(null);
  const dictStatsReqSeqRef = useRef(0);
  const localAiProbeAbortRef = useRef<AbortController | null>(null);
  const localAiProbeSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  const refreshCacheStats = useCallback(async () => {
    try {
      const stats = await getTranslationCacheStatsAsync();
      if (isMountedRef.current) {
        setCacheStats(stats);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const refreshDictStats = useCallback(async () => {
    const seq = ++dictStatsReqSeqRef.current;
    try {
      const stats = await getDictionaryStats();
      if (isMountedRef.current && seq === dictStatsReqSeqRef.current) {
        setDictStats(stats);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const showCacheMessage = useCallback((ok: boolean, text: string) => {
    if (!isMountedRef.current) return;
    setCacheMessage({ ok, text });
    if (cacheClearedTimerRef.current) clearTimeout(cacheClearedTimerRef.current);
    cacheClearedTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setCacheMessage(null);
      cacheClearedTimerRef.current = null;
    }, 4000);
  }, []);

  const checkStatus = useCallback(async (force = false) => {
    statusAbortRef.current?.abort();
    const controller = new AbortController();
    statusAbortRef.current = controller;

    setApiStatus("checking");
    setApiStatusMessage(null);
    try {
      const url = force ? "/api/status?force=1" : "/api/status";
      const res = await fetch(url, { signal: controller.signal });
      const data = await res.json();
      if (!isMountedRef.current || controller.signal.aborted) return;
      setApiStatus(data.connected ? "connected" : "disconnected");
      setApiStatusMessage(
        !data.connected && typeof data.message === "string" && data.message.trim()
          ? data.message.trim()
          : null
      );
    } catch {
      if (!isMountedRef.current || controller.signal.aborted) return;
      setApiStatus("disconnected");
      setApiStatusMessage(null);
    } finally {
      if (statusAbortRef.current === controller) {
        statusAbortRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    setDefaultLanguage(getSettings().defaultLanguage);
    setOcrAutoClean(getOcrAutoCleanEnabled());
    setCanClearOcrCache(
      typeof window !== "undefined" &&
        (typeof window.electronAPI?.clearOcrCache === "function" ||
          typeof window.indexedDB !== "undefined")
    );
    const enabledInitial = getDictionaryEnabled();
    setDictEnabled(enabledInitial);
    setDictInfoDismissed(getDictionaryInfoDismissed());
    const savedLocalAi = getLocalAiSettings();
    setLocalAiSettings(savedLocalAi);
    setLocalAiUrlInput(savedLocalAi.baseUrl);
    setActiveCloudProvider(getCloudAiSettings().activeProvider);
    void readSystemHardwareInfoSafe(
      typeof window !== "undefined" ? window.electronAPI : undefined
    ).then((info) => {
      if (isMountedRef.current) setSystemHardwareInfo(info);
    });
    checkStatus();
    void refreshCacheStats();
    void (async () => {
      if (enabledInitial) {
        await ensureStarterSeeded().catch(() => false);
      }
      await refreshDictStats();
    })();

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
      localAiProbeAbortRef.current?.abort();
      localAiProbeAbortRef.current = null;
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
  }, [checkStatus, refreshCacheStats, refreshDictStats]);

  async function saveApiKey() {
    const cleaned = keyInput.replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
    if (!window.electronAPI || !cleaned) return;
    setKeyBusy(true);
    setKeyMessage(null);
    try {
      const res = await window.electronAPI.setGeminiApiKey(cleaned);
      if (!isMountedRef.current) return;
      if (res.ok) {
        setKeyInput("");
        if (res.status) setDesktop(res.status);
        setKeyMessage({ ok: true, text: "บันทึก API Key แล้ว" });
        void checkStatus(true);
      } else {
        setKeyMessage({ ok: false, text: res.error || "บันทึกไม่สำเร็จ" });
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      setKeyMessage({
        ok: false,
        text: err instanceof Error ? err.message : "บันทึก API Key ไม่สำเร็จ",
      });
    } finally {
      if (isMountedRef.current) setKeyBusy(false);
    }
  }

  async function removeApiKey() {
    if (!window.electronAPI) return;
    setKeyBusy(true);
    setKeyMessage(null);
    try {
      const res = await window.electronAPI.clearGeminiApiKey();
      if (!isMountedRef.current) return;
      if (res.status) setDesktop(res.status);
      setKeyMessage(
        res.ok
          ? { ok: true, text: "ลบ API Key ที่บันทึกไว้แล้ว" }
          : { ok: false, text: res.error || "ลบไม่สำเร็จ" }
      );
      void checkStatus(true);
    } catch (err) {
      if (!isMountedRef.current) return;
      setKeyMessage({
        ok: false,
        text: err instanceof Error ? err.message : "ลบ API Key ไม่สำเร็จ",
      });
    } finally {
      if (isMountedRef.current) setKeyBusy(false);
    }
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
    void clearTranslationCacheAsync({ resetStats: true }).then(refreshCacheStats);
    void clearWebOcrCacheAsync();
    setConfirmClear(false);
    setCleared(true);
    if (clearedTimerRef.current) clearTimeout(clearedTimerRef.current);
    clearedTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setCleared(false);
      clearedTimerRef.current = null;
    }, 2500);
  }

  async function handleClearTranslationCache() {
    if (cacheBusy) return;
    setCacheBusy(true);
    try {
      await clearTranslationCacheAsync();
      await refreshCacheStats();
      if (!isMountedRef.current) return;
      setConfirmClearCache(false);
      showCacheMessage(true, "ล้างแคชคำแปลเรียบร้อยแล้ว");
    } catch {
      showCacheMessage(false, "ล้างแคชคำแปลไม่สำเร็จ");
    } finally {
      if (isMountedRef.current) setCacheBusy(false);
    }
  }

  async function handleCacheConfigChange(patch: Partial<TranslationCacheConfig>) {
    if (cacheBusy) return;
    setCacheBusy(true);
    try {
      await saveTranslationCacheConfigAsync(patch);
      await refreshCacheStats();
      showCacheMessage(true, "บันทึกการตั้งค่าแคชแล้ว");
    } catch {
      showCacheMessage(false, "ไม่สามารถบันทึกการตั้งค่าแคชได้");
    } finally {
      if (isMountedRef.current) setCacheBusy(false);
    }
  }

  async function handleExportCache() {
    if (cacheBusy) return;
    setCacheBusy(true);
    try {
      const { json, entryCount } = await exportTranslationCacheJsonAsync();
      if (!isMountedRef.current) return;
      const blob = new Blob([json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 10);
      const link = document.createElement("a");
      link.href = url;
      link.download = `kotoba-translation-cache-${stamp}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showCacheMessage(true, `ส่งออกแคช ${entryCount.toLocaleString()} รายการเรียบร้อยแล้ว`);
    } catch {
      showCacheMessage(false, "ส่งออกแคชคำแปลไม่สำเร็จ");
    } finally {
      if (isMountedRef.current) setCacheBusy(false);
    }
  }

  async function handleImportCacheFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || cacheBusy) return;

    setCacheBusy(true);
    try {
      const raw = await file.text();
      const res = await importTranslationCacheJsonAsync(raw);
      if (!isMountedRef.current) return;
      if (!res.ok) {
        showCacheMessage(false, res.error);
        return;
      }
      await refreshCacheStats();
      const skippedNote =
        res.skippedInvalid > 0 ? ` (ข้ามรายการไม่สมบูรณ์ ${res.skippedInvalid})` : "";
      showCacheMessage(
        true,
        `นำเข้าสำเร็จ: เพิ่มใหม่ ${res.added.toLocaleString()}, อัปเดต ${res.updated.toLocaleString()}, คงเดิม ${res.keptExisting.toLocaleString()}${skippedNote}`
      );
    } catch {
      showCacheMessage(false, "อ่านไฟล์นำเข้าไม่สำเร็จ");
    } finally {
      if (isMountedRef.current) setCacheBusy(false);
    }
  }

  function handleToggleDictionaryEnabled() {
    const next = !dictEnabled;
    setDictEnabled(next);
    setDictionaryEnabled(next);
    if (next) {
      void (async () => {
        await ensureStarterSeeded().catch(() => false);
        await refreshDictStats();
      })();
    } else {
      void refreshDictStats();
    }
  }

  function handleDismissDictInfo() {
    setDictInfoDismissed(true);
    setDictionaryInfoDismissed(true);
  }

  async function executeDictImport(rawText: string, replaceExisting: boolean) {
    setDictImporting(true);
    setDictImportProgress(null);
    setDictPendingCollision(null);
    setDictImportReport(null);
    try {
      const res = await importDictionaryPack(rawText, {
        replaceExisting,
        isBuiltIn: false,
        onProgress: (written, total) => {
          if (isMountedRef.current) {
            setDictImportProgress({ written, total });
          }
        },
      });
      if (!isMountedRef.current) return;
      if (!res.ok) {
        setDictImportReport(buildDictionaryImportReport({ ok: false, error: res.error }));
        return;
      }
      setDictImportReport(
        buildDictionaryImportReport({
          ok: true,
          packId: res.meta.packId,
          packName: res.meta.name,
          entryCount: res.entryCount,
          skippedCount: res.skippedCount,
          duplicateCount: res.duplicateCount,
          errors: res.errors,
        })
      );
      await refreshDictStats();
    } catch {
      if (!isMountedRef.current) return;
      setDictImportReport(
        buildDictionaryImportReport({ ok: false, error: "นำเข้าชุดพจนานุกรมไม่สำเร็จ" })
      );
    } finally {
      if (isMountedRef.current) {
        setDictImporting(false);
        setDictImportProgress(null);
      }
    }
  }

  async function handleImportDictFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || dictImporting) return;

    setDictPendingCollision(null);
    setDictImportReport(null);

    const existingPacks = await listDictionaryPacks();
    if (!isMountedRef.current) return;
    const existingPackIds = existingPacks.map((p) => p.packId);

    const earlyCheck = preflightDictionaryImport({
      fileName: file.name,
      fileSizeBytes: file.size,
      existingPackIds,
    });
    if (!earlyCheck.ok) {
      setDictImportReport(
        buildDictionaryImportReport({
          ok: false,
          error: earlyCheck.error,
          rejectedCount: earlyCheck.rejectedCount,
        })
      );
      return;
    }

    let rawText = "";
    try {
      rawText = await file.text();
    } catch {
      if (!isMountedRef.current) return;
      setDictImportReport(
        buildDictionaryImportReport({ ok: false, error: "ไม่สามารถอ่านไฟล์ที่เลือกได้" })
      );
      return;
    }

    if (!isMountedRef.current) return;

    const fullCheck = preflightDictionaryImport({
      fileName: file.name,
      fileSizeBytes: file.size,
      rawText,
      existingPackIds,
    });
    if (!fullCheck.ok) {
      setDictImportReport(
        buildDictionaryImportReport({
          ok: false,
          error: fullCheck.error,
          rejectedCount: fullCheck.rejectedCount,
        })
      );
      return;
    }

    if (fullCheck.requiresReplaceConfirm && fullCheck.parsed) {
      setDictPendingCollision({
        fileName: file.name,
        rawText,
        packId: fullCheck.parsed.meta.packId,
        packName: fullCheck.parsed.meta.name,
        entryCount: fullCheck.parsed.entries.length,
      });
      return;
    }

    await executeDictImport(rawText, false);
  }

  async function handleClearOcrCache() {
    if (clearingOcrCache) return;
    setClearingOcrCache(true);
    setOcrCacheMessage(null);
    try {
      const webCleared = await clearWebOcrCacheAsync();
      let desktopOk = true;
      let desktopErr: string | undefined;
      if (window.electronAPI?.clearOcrCache) {
        const res = await window.electronAPI.clearOcrCache();
        desktopOk = Boolean(res?.ok);
        desktopErr = res?.error;
      }
      if (!isMountedRef.current) return;
      setConfirmClearOcrCache(false);
      const ok = window.electronAPI?.clearOcrCache ? desktopOk : webCleared;
      setOcrCacheMessage(
        ok
          ? { ok: true, text: "ล้างแคชภาพ OCR เรียบร้อยแล้ว" }
          : { ok: false, text: desktopErr || "ล้างแคชภาพ OCR ไม่สำเร็จ" }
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

  function handleToggleLocalAiEnabled() {
    if (localAiSettings.enabled) {
      localAiProbeAbortRef.current?.abort();
      localAiProbeAbortRef.current = null;
      const next = saveLocalAiSettings({ enabled: false });
      setLocalAiSettings(next);
      return;
    }
    if (shouldShowLocalAiHardwareWarning(localAiSettings, true)) {
      setLocalAiHardwareModal("confirm");
      return;
    }
    const next = saveLocalAiSettings({ enabled: true });
    setLocalAiSettings(next);
  }

  function handleConfirmEnableLocalAi() {
    const next = saveLocalAiSettings({
      warningAcknowledged: true,
      enabled: true,
    });
    setLocalAiSettings(next);
    setLocalAiHardwareModal(null);
  }

  function handleSelectLocalAiPreset(preset: LocalAiPreset) {
    localAiProbeAbortRef.current?.abort();
    localAiProbeAbortRef.current = null;
    setLocalAiProbing(false);
    setLocalAiStatusMsg(null);
    if (preset === "ollama" || preset === "lmstudio") {
      const presetUrl = LOCAL_AI_PRESETS[preset];
      const next = saveLocalAiSettings({ preset, baseUrl: presetUrl });
      setLocalAiSettings(next);
      setLocalAiUrlInput(next.baseUrl);
      return;
    }
    const next = saveLocalAiSettings({ preset: "custom" });
    setLocalAiSettings(next);
  }

  async function handleTestLocalAiConnection() {
    localAiProbeAbortRef.current?.abort();
    const controller = new AbortController();
    localAiProbeAbortRef.current = controller;
    const seq = ++localAiProbeSeqRef.current;

    setLocalAiProbing(true);
    setLocalAiStatusMsg(null);

    try {
      const res = await fetch("/api/local-llm/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: localAiUrlInput.trim() }),
        signal: controller.signal,
      });
      const body = await res.json().catch(() => null);
      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        seq !== localAiProbeSeqRef.current
      ) {
        return;
      }

      if (!res.ok || !body?.ok) {
        setLocalAiStatusMsg({
          ok: false,
          text:
            body?.error?.message ||
            "ไม่สามารถเชื่อมต่อ Local AI (Ollama / LM Studio) ได้",
        });
        return;
      }

      const discovered: string[] = Array.isArray(body.models)
        ? body.models.filter(
            (item: unknown): item is string =>
              typeof item === "string" && item.trim().length > 0
          )
        : [];
      const canonicalUrl =
        typeof body.baseUrl === "string" && body.baseUrl.trim()
          ? body.baseUrl.trim()
          : localAiUrlInput.trim();
      const autoModel =
        !localAiSettings.model.trim() && discovered.length > 0 ? discovered[0] : undefined;
      const next = saveLocalAiSettings({
        baseUrl: canonicalUrl,
        ...(autoModel ? { model: autoModel } : {}),
      });
      setLocalAiSettings(next);
      setLocalAiUrlInput(next.baseUrl);
      setLocalAiModels(discovered);
      setLocalAiStatusMsg({
        ok: true,
        text:
          discovered.length > 0
            ? `เชื่อมต่อสำเร็จ · พบ ${discovered.length} โมเดลพร้อมใช้งาน`
            : "เชื่อมต่อเซิร์ฟเวอร์สำเร็จ แต่ยังไม่พบโมเดลที่ติดตั้งใน Ollama / LM Studio",
      });
    } catch {
      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        seq !== localAiProbeSeqRef.current
      ) {
        return;
      }
      setLocalAiStatusMsg({
        ok: false,
        text: "ไม่สามารถเชื่อมต่อ Local AI (Ollama / LM Studio) ได้ กรุณาตรวจสอบว่าเปิดโปรแกรมอยู่",
      });
    } finally {
      if (localAiProbeAbortRef.current === controller) {
        localAiProbeAbortRef.current = null;
      }
      if (isMountedRef.current && seq === localAiProbeSeqRef.current) {
        setLocalAiProbing(false);
      }
    }
  }

  function handleLocalAiModelChange(model: string) {
    const next = saveLocalAiSettings({ model });
    setLocalAiSettings(next);
  }

  function handleToggleLocalAiFallback() {
    const next = saveLocalAiSettings({
      fallbackToGemini: !localAiSettings.fallbackToGemini,
    });
    setLocalAiSettings(next);
  }

  const sectionSpacing = mode === "popup" ? "mb-6" : "mb-8";
  const activeCategoryMeta =
    activeCategory && activeCategory !== "guide"
      ? SETTINGS_CATEGORY_MAP[activeCategory]
      : null;

  const scrollPanelToTop = useCallback(() => {
    const anchor = panelTopRef.current;
    if (anchor) {
      let parent = anchor.parentElement;
      while (parent && parent !== document.body && parent !== document.documentElement) {
        const style = window.getComputedStyle(parent);
        if (style.overflowY === "auto" || style.overflowY === "scroll") {
          parent.scrollTop = 0;
          return;
        }
        parent = parent.parentElement;
      }
    }
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "auto" });
    }
  }, []);

  useEffect(() => {
    scrollPanelToTop();
  }, [activeCategory, scrollPanelToTop]);

  function renderCategoryRightMeta(categoryId: SettingsCategoryId) {
    if (categoryId === "language") {
      return (
        <span className="text-xs text-ink-soft dark:text-ink-dark/60 shrink-0">
          {defaultLanguage}
        </span>
      );
    }
    if (categoryId === "gemini") {
      if (activeCloudProvider !== "gemini") {
        const providerLabel = getCloudProviderDisplayName(activeCloudProvider);
        const cloudKeyConfigured = Boolean(desktop?.cloudKeyStatuses?.[activeCloudProvider]?.configured);
        return (
          <span
            className={`text-[11px] shrink-0 ${
              cloudKeyConfigured
                ? "text-emerald-600 dark:text-emerald-400"
                : desktop
                  ? "text-vermilion"
                  : "text-ink-soft dark:text-ink-dark/60"
            }`}
          >
            {cloudKeyConfigured
              ? `${providerLabel} · พร้อม`
              : desktop
                ? `${providerLabel} · ยังไม่ใส่คีย์`
                : providerLabel}
          </span>
        );
      }
      return (
        <span
          className={`text-[11px] shrink-0 ${
            apiStatus === "connected"
              ? "text-emerald-600 dark:text-emerald-400"
              : apiStatus === "disconnected"
                ? "text-vermilion"
                : "text-ink-soft dark:text-ink-dark/50"
          }`}
        >
          {apiStatus === "connected"
            ? "เชื่อมต่อแล้ว"
            : apiStatus === "disconnected"
              ? "ไม่ได้เชื่อมต่อ"
              : "..."}
        </span>
      );
    }
    if (categoryId === "local-cloud") {
      return (
        <span
          className={`text-[11px] shrink-0 px-1.5 py-0.5 rounded-full border ${
            localAiSettings.enabled
              ? "border-teal-500/35 bg-teal-500/10 text-teal-700 dark:text-teal-300"
              : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60"
          }`}
        >
          {localAiSettings.enabled ? "Local AI" : dictEnabled ? "0-Token" : "ปิด"}
        </span>
      );
    }
    if (categoryId === "desktop") {
      return (
        <span className="text-[11px] font-mono text-ink-soft dark:text-ink-dark/60 shrink-0">
          {appVersion ? `v${appVersion}` : desktop ? "Desktop" : "Web"}
        </span>
      );
    }
    return null;
  }

  return (
    <>
      <div ref={panelTopRef} aria-hidden="true" />
      {mode === "page" && !activeCategory && (
        <header className="mb-6">
          <h1 className="font-display text-2xl text-ink dark:text-ink-dark">Settings</h1>
        </header>
      )}

      {/* Top-Level Category List (iOS-style grouped inset cards using existing gif-refs icons) */}
      {!activeCategory && (
        <div className="kotoba-reveal space-y-4">
          {SETTINGS_CATEGORY_GROUPS.map((group, groupIdx) => (
            <div
              key={groupIdx}
              className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark divide-y divide-line dark:divide-line-dark overflow-hidden"
            >
              {group.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  onClick={() => setActiveCategory(category.id)}
                  className="kotoba-btn focus-ring w-full flex items-center gap-3 px-3.5 py-3 text-left hover:bg-surface/80 dark:hover:bg-surface-dark/70 transition-colors"
                >
                  <span className="w-9 h-9 rounded-lg overflow-hidden shrink-0 border border-line/70 dark:border-line-dark bg-surface dark:bg-surface-dark flex items-center justify-center">
                    <SettingsCategoryIcon
                      src={category.iconUrl}
                      alt={category.label}
                      animated={shouldAnimate}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-ink dark:text-ink-dark truncate">
                      {category.label}
                    </span>
                    <span className="block text-[11px] text-ink-soft dark:text-ink-dark/55 truncate mt-0.5">
                      {category.subtitle}
                    </span>
                  </span>
                  {renderCategoryRightMeta(category.id)}
                  <ChevronRight
                    size={16}
                    className="text-ink-soft/50 dark:text-ink-dark/40 shrink-0"
                  />
                </button>
              ))}
            </div>
          ))}

          {/* Dedicated User Guide entry row (does not alter the 6 GIF-backed SETTINGS_CATEGORIES) */}
          <div className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark overflow-hidden">
            <button
              type="button"
              onClick={() => setActiveCategory("guide")}
              className="kotoba-btn focus-ring w-full flex items-center gap-3 px-3.5 py-3 text-left hover:bg-surface/80 dark:hover:bg-surface-dark/70 transition-colors"
            >
              <span className="w-9 h-9 rounded-lg overflow-hidden shrink-0 border border-line/70 dark:border-line-dark bg-surface dark:bg-surface-dark flex items-center justify-center">
                <SettingsCategoryIcon
                  src={GUIDE_ICON_URL}
                  alt={USER_GUIDE_CONTENT.meta.title}
                  animated={shouldAnimate}
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-ink dark:text-ink-dark truncate">
                  {USER_GUIDE_CONTENT.meta.title}
                </span>
                <span className="block text-[11px] text-ink-soft dark:text-ink-dark/55 truncate mt-0.5">
                  {USER_GUIDE_CONTENT.meta.subtitle}
                </span>
              </span>
              <ChevronRight
                size={16}
                className="text-ink-soft/50 dark:text-ink-dark/40 shrink-0"
              />
            </button>
          </div>

          <p className="text-[11px] text-center text-ink-soft/70 dark:text-ink-dark/40 pt-1">
            Kotoba {appVersion ? `v${appVersion}` : ""} · แตะหมวดหมู่เพื่อตั้งค่า
          </p>
        </div>
      )}

      {/* Sub-view Header Bar (< Settings | User Guide) */}
      {activeCategory === "guide" && (
        <div className="kotoba-reveal mb-5 pb-3 border-b border-line dark:border-line-dark flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setActiveCategory(null)}
            className="kotoba-btn focus-ring inline-flex items-center gap-1 text-xs sm:text-sm font-medium text-ai-600 dark:text-ai-300 hover:text-ai-700 dark:hover:text-ai-200 rounded px-1.5 py-1 -ml-1.5 shrink-0"
          >
            <ChevronLeft size={16} />
            {USER_GUIDE_CONTENT.meta.backLabel}
          </button>
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-6 h-6 rounded-md overflow-hidden shrink-0 border border-line/70 dark:border-line-dark bg-surface dark:bg-surface-dark">
              <SettingsCategoryIcon
                src={GUIDE_ICON_URL}
                alt=""
                ariaHidden
                animated={shouldAnimate}
              />
            </span>
            <h2 className="text-sm font-semibold text-ink dark:text-ink-dark truncate">
              {USER_GUIDE_CONTENT.meta.title}
            </h2>
          </div>
        </div>
      )}

      {/* In-App End-User Guide View */}
      {activeCategory === "guide" && (
        <section className={sectionSpacing}>
          <UserGuideView
            mode={mode}
            onNavigateCategory={(categoryId) => setActiveCategory(categoryId)}
          />
        </section>
      )}

      {/* Sub-view Header Bar (< Settings | Category Title) */}
      {activeCategoryMeta && (
        <div className="kotoba-reveal mb-5 pb-3 border-b border-line dark:border-line-dark flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setActiveCategory(null)}
            className="kotoba-btn focus-ring inline-flex items-center gap-1 text-xs sm:text-sm font-medium text-ai-600 dark:text-ai-300 hover:text-ai-700 dark:hover:text-ai-200 rounded px-1.5 py-1 -ml-1.5 shrink-0"
          >
            <ChevronLeft size={16} />
            Settings
          </button>
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-6 h-6 rounded-md overflow-hidden shrink-0 border border-line/70 dark:border-line-dark bg-surface dark:bg-surface-dark">
              <SettingsCategoryIcon
                src={activeCategoryMeta.iconUrl}
                alt=""
                ariaHidden
                animated={shouldAnimate}
              />
            </span>
            <h2 className="text-sm font-semibold text-ink dark:text-ink-dark truncate">
              {activeCategoryMeta.label}
            </h2>
          </div>
        </div>
      )}

      {/* Category 1: ภาษาเริ่มต้น */}
      {activeCategory === "language" && (
        <section className={`kotoba-reveal ${sectionSpacing}`}>
          <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-2.5 px-1">
            ภาษาเริ่มต้น (Default Source Language)
          </h3>
          <div
            role="radiogroup"
            aria-label="ภาษาเริ่มต้น"
            className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark divide-y divide-line dark:divide-line-dark overflow-hidden"
          >
            {(
              [
                { id: "Japanese", label: "Japanese", caption: "ภาษาญี่ปุ่น → ไทย" },
                { id: "English", label: "English", caption: "ภาษาอังกฤษ → ไทย" },
              ] as const
            ).map((lang) => {
              const selected = defaultLanguage === lang.id;
              return (
                <button
                  key={lang.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setLanguage(lang.id)}
                  className="kotoba-btn focus-ring w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-surface/80 dark:hover:bg-surface-dark/70 transition-colors"
                >
                  <div>
                    <span className="block text-sm font-medium text-ink dark:text-ink-dark">
                      {lang.label}
                    </span>
                    <span className="block text-xs text-ink-soft dark:text-ink-dark/55">
                      {lang.caption}
                    </span>
                  </div>
                  {selected && (
                    <Check size={17} className="text-ai-600 dark:text-ai-300 shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Category 2: Personalization · Motion & Animation */}
      {activeCategory === "personalization" && (
        <div className="kotoba-reveal">
          <section className={sectionSpacing}>
            <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
              Personalization
            </h3>
            <PersonalizationPanel />
          </section>

          <section className={sectionSpacing}>
            <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
              Motion &amp; Animation
            </h3>
            <MotionSettings />
          </section>
        </div>
      )}

      {/* Category 3: Gemini & Cloud AI API Configuration */}
      {activeCategory === "gemini" && (
      <section className={`kotoba-reveal ${sectionSpacing} space-y-4`}>
        <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          AI API Configuration (Gemini &amp; Multi-Provider)
        </h3>
        <CloudAiProviderSettings
          desktop={desktop}
          onDesktopStatusChange={(next) => setDesktop(next)}
          ocrEngine={ocrEngine}
          onSwitchToWindowsOcr={() => handleOcrEngineChange("windows")}
          onActiveProviderChange={setActiveCloudProvider}
          geminiConfigSlot={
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
                  onClick={() => void checkStatus(true)}
                  className="kotoba-btn focus-ring shrink-0 text-xs text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20"
                >
                  Recheck
                </button>
              </div>
              {apiStatus === "disconnected" && apiStatusMessage && (
                <p className="text-xs text-vermilion/90 mt-2 leading-relaxed">
                  {apiStatusMessage}
                </p>
              )}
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
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing && !keyBusy && keyInput.trim()) {
                          e.preventDefault();
                          void saveApiKey();
                        }
                      }}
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
          }
        />
      </section>
      )}

      {/* Category 5: Desktop App (+ Keybinds & About Kotoba) */}
      {activeCategory === "desktop" && (
        <div className="kotoba-reveal">
          <section className={sectionSpacing}>
            <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
              Keybinds &amp; Shortcuts
            </h3>
            <KeybindSettings
              desktop={desktop}
              onDesktopStatusChange={(next) => setDesktop(next)}
            />
          </section>

          {desktop ? (
            <section className={sectionSpacing}>
              <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
                Desktop App
              </h3>
          <div className="border border-line dark:border-line-dark rounded-lg p-4 space-y-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2 text-ink dark:text-ink-dark">
                <Monitor size={15} className="shrink-0 text-ai-600 dark:text-ai-300" /> Text Extractor Shortcut
              </span>
              <span
                className={`text-xs font-mono ${
                  !desktop.shortcut
                    ? "text-ink-soft/60 dark:text-ink-dark/45"
                    : desktop.shortcutRegistered
                      ? "text-ink-soft dark:text-ink-dark/60"
                      : "text-vermilion"
                }`}
              >
                {!desktop.shortcut
                  ? "ปิดอยู่"
                  : `${desktop.shortcut.replace("CommandOrControl", "Ctrl")}${
                      desktop.shortcutRegistered ? " ✓" : " (ถูกโปรแกรมอื่นใช้งานอยู่)"
                    }`}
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
                  {ocrEngine === "auto"
                    ? "แนะนำ (ค่าเริ่มต้น): Windows OCR 0 Quota → Gemini fallback อัตโนมัติ"
                    : ocrEngine === "gemini"
                      ? "แม่นยำสูงสุด (แยก きよう/きょ, つ/っ · ใช้ Gemini Token)"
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
          ) : (
            <section className={sectionSpacing}>
              <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
                Desktop App
              </h3>
              <div className="border border-line dark:border-line-dark rounded-lg p-4 text-xs text-ink-soft dark:text-ink-dark/60 leading-relaxed">
                การตั้งค่าเฉพาะแอปเดสก์ท็อป (คีย์ลัดจับภาพหน้าจอ, Windows OCR และโฟลเดอร์ข้อมูลผู้ใช้)
                จะแสดงเมื่อเปิดใช้งานผ่านโปรแกรม Kotoba บน Windows Desktop
              </div>
            </section>
          )}

      <section className={sectionSpacing}>
        <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          OCR Text Cleanup
        </h3>
        <div className="border border-line dark:border-line-dark rounded-lg p-4 flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-ink dark:text-ink-dark">
                ปรับข้อความ OCR อัตโนมัติ
              </span>
              <span className="inline-flex items-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 px-2 py-0.5 text-[10px] font-medium">
                0 Token
              </span>
            </div>
            <p className="text-xs text-ink-soft dark:text-ink-dark/60 leading-relaxed">
              ตัดเศษอักขระต่างภาษาที่ไม่เกี่ยวข้อง (เช่น こんにちはจิ → こんにちは), สัญลักษณ์ขอบเกม (▼, |)
              และแก้คาตาคานะที่ OCR อ่านเพี้ยนอัตโนมัติ พร้อมปุ่มคืนค่าต้นฉบับใน 1 คลิก
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={ocrAutoClean}
            aria-label="เปิดหรือปิดการปรับข้อความ OCR อัตโนมัติ"
            onClick={() => {
              const next = !ocrAutoClean;
              setOcrAutoClean(next);
              setOcrAutoCleanEnabled(next);
            }}
            className={`kotoba-btn focus-ring relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
              ocrAutoClean ? "bg-ai-600" : "bg-line dark:bg-line-dark"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                ocrAutoClean ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>
      </section>

      <section className={sectionSpacing}>
        <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          About Kotoba
        </h3>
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
        </div>
      )}

      {/* Category 4: Local Cloud & Zero-Token Mode */}
      {activeCategory === "local-cloud" && (
      <section className={`kotoba-reveal ${sectionSpacing}`}>
        <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          Local Cloud &amp; Zero-Token Mode
        </h3>
        <div className="border border-line dark:border-line-dark rounded-lg p-4 mb-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-sm text-ink dark:text-ink-dark flex items-center gap-1.5">
                <Database size={14} className="text-ai-600 dark:text-ai-300" />
                แคชคำแปลบนเครื่อง
              </p>
              <p className="text-xs text-ink-soft dark:text-ink-dark/50 mt-1">
                เก็บข้อความและผลคำแปลไว้ในเครื่องนี้เท่านั้น เพื่อลดการใช้โควตาเมื่อแปลข้อความเดิมซ้ำ
              </p>
            </div>
            {cacheStats && (
              <span className="shrink-0 text-[10px] px-2 py-0.5 rounded-full border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60">
                {cacheStats.storageBackend === "indexeddb" ? "IndexedDB" : "LocalStorage"}
              </span>
            )}
          </div>

          {/* Stats summary */}
          <div className="mt-3 grid grid-cols-3 gap-2">
            <div className="rounded bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark px-2.5 py-2">
              <p className="text-[11px] text-ink-soft dark:text-ink-dark/50">รายการในแคช</p>
              <p className="text-sm font-medium text-ink dark:text-ink-dark mt-0.5">
                {cacheStats
                  ? `${cacheStats.entryCount.toLocaleString()} / ${cacheStats.maxEntries.toLocaleString()}`
                  : "—"}
              </p>
            </div>
            <div className="rounded bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark px-2.5 py-2">
              <p className="text-[11px] text-ink-soft dark:text-ink-dark/50">พื้นที่โดยประมาณ</p>
              <p className="text-sm font-medium text-ink dark:text-ink-dark mt-0.5">
                {cacheStats ? formatCacheBytes(cacheStats.approxBytes) : "—"}
              </p>
            </div>
            <div className="rounded bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark px-2.5 py-2">
              <p className="text-[11px] text-ink-soft dark:text-ink-dark/50">ประหยัด API แล้ว</p>
              <p className="text-sm font-medium text-ai-700 dark:text-ai-200 mt-0.5">
                {cacheStats ? `${cacheStats.totalHits.toLocaleString()} ครั้ง` : "—"}
              </p>
            </div>
          </div>

          {/* Config controls: Max Entries & TTL */}
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1 text-xs text-ink-soft dark:text-ink-dark/60">
              <span>ขนาดแคชสูงสุด</span>
              <select
                disabled={cacheBusy || !cacheStats}
                value={cacheStats?.maxEntries ?? 5000}
                onChange={(e) =>
                  void handleCacheConfigChange({
                    maxEntries: Number(e.target.value) as TranslationCacheConfig["maxEntries"],
                  })
                }
                className="rounded border border-line dark:border-line-dark bg-surface dark:bg-surface-dark px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark focus:outline-none focus:border-ai-500 disabled:opacity-50"
              >
                {TRANSLATION_CACHE_ALLOWED_MAX_ENTRIES.map((cap) => (
                  <option key={cap} value={cap}>
                    {cap.toLocaleString()} รายการ
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-soft dark:text-ink-dark/60">
              <span>อายุแคช (TTL)</span>
              <select
                disabled={cacheBusy || !cacheStats}
                value={cacheStats?.ttlDays ?? 0}
                onChange={(e) =>
                  void handleCacheConfigChange({
                    ttlDays: Number(e.target.value) as TranslationCacheConfig["ttlDays"],
                  })
                }
                className="rounded border border-line dark:border-line-dark bg-surface dark:bg-surface-dark px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark focus:outline-none focus:border-ai-500 disabled:opacity-50"
              >
                {TRANSLATION_CACHE_ALLOWED_TTL_DAYS.map((days) => (
                  <option key={days} value={days}>
                    {days === 0 ? "ไม่หมดอายุ" : `${days} วัน`}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Actions */}
          <input
            ref={importFileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleImportCacheFile(e)}
            className="hidden"
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={cacheBusy}
              onClick={() => setInspectorOpen(true)}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ink dark:text-ink-dark border border-line dark:border-line-dark rounded px-3 py-1.5 hover:bg-surface dark:hover:bg-surface-dark disabled:opacity-50"
            >
              <Database size={13} /> จัดการรายการ
            </button>
            <button
              type="button"
              disabled={cacheBusy}
              onClick={() => void handleExportCache()}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ink dark:text-ink-dark border border-line dark:border-line-dark rounded px-3 py-1.5 hover:bg-surface dark:hover:bg-surface-dark disabled:opacity-50"
            >
              <Download size={13} /> ส่งออก (.json)
            </button>
            <button
              type="button"
              disabled={cacheBusy}
              onClick={() => importFileInputRef.current?.click()}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ink dark:text-ink-dark border border-line dark:border-line-dark rounded px-3 py-1.5 hover:bg-surface dark:hover:bg-surface-dark disabled:opacity-50"
            >
              <Upload size={13} /> นำเข้า (.json)
            </button>
            {!confirmClearCache && (
              <button
                type="button"
                disabled={cacheBusy}
                onClick={() => setConfirmClearCache(true)}
                className="kotoba-btn focus-ring text-xs font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
              >
                ล้างแคชคำแปล
              </button>
            )}
          </div>

          {confirmClearCache && (
            <div className="kotoba-reveal mt-3 flex items-center gap-2 bg-ai-50/70 dark:bg-ai-700/20 rounded px-3 py-2.5">
              <AlertTriangle size={15} className="text-ai-600 dark:text-ai-300 shrink-0" />
              <span className="text-sm text-ink dark:text-ink-dark flex-1">
                ยืนยันการล้างแคชคำแปล?
              </span>
              <button
                type="button"
                disabled={cacheBusy}
                onClick={() => void handleClearTranslationCache()}
                className="kotoba-btn focus-ring text-xs font-medium bg-ai-600 text-white rounded px-3 py-1.5 hover:bg-ai-700 disabled:opacity-50"
              >
                ยืนยัน
              </button>
              <button
                type="button"
                disabled={cacheBusy}
                onClick={() => setConfirmClearCache(false)}
                className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 rounded px-2 py-1.5 disabled:opacity-50"
              >
                ยกเลิก
              </button>
            </div>
          )}

          {cacheMessage && (
            <p
              className={`mt-2 text-xs ${
                cacheMessage.ok ? "text-ai-600 dark:text-ai-300" : "text-vermilion"
              }`}
            >
              {cacheMessage.text}
            </p>
          )}
        </div>
        <TranslationCacheModal
          open={inspectorOpen}
          onClose={() => setInspectorOpen(false)}
          onChanged={() => void refreshCacheStats()}
        />

        {/* Local Dictionary (Offline) Card */}
        <div className="border border-line dark:border-line-dark rounded-lg p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-sm text-ink dark:text-ink-dark flex items-center gap-1.5">
                <BookOpen size={14} className="text-ai-600 dark:text-ai-300" />
                พจนานุกรมในเครื่อง (Offline)
              </p>
              <p className="text-xs text-ink-soft dark:text-ink-dark/50 mt-1">
                เปิดดูความหมายคำศัพท์เดี่ยวและคำผันจากเครื่องนี้โดยไม่ใช้ AI (0 Token) สำหรับคำที่ยังไม่เคยแปล
              </p>
            </div>
            <span className="shrink-0 text-[10px] px-2 py-0.5 rounded-full border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60">
              IndexedDB
            </span>
          </div>

          {/* Master ON/OFF Toggle */}
          <div className="mt-3 flex items-center justify-between gap-3 rounded bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark px-3 py-2">
            <span className="text-xs font-medium text-ink dark:text-ink-dark">
              เปิดใช้งานพจนานุกรมในเครื่อง
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={dictEnabled}
              aria-label="เปิดใช้งานพจนานุกรมในเครื่อง"
              onClick={handleToggleDictionaryEnabled}
              className={`kotoba-btn focus-ring relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                dictEnabled
                  ? "bg-ai-600 border-ai-600"
                  : "bg-slate-300 border-slate-400/80 dark:bg-slate-600/80 dark:border-slate-500"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-sm ring-1 ring-black/10 transition-transform ${
                  dictEnabled ? "translate-x-4" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>

          {/* One-time dismissible info note */}
          {!dictInfoDismissed && (
            <div className="kotoba-reveal mt-3 rounded-lg border border-ai-200 dark:border-ai-700/60 bg-ai-50/60 dark:bg-ai-700/15 px-3 py-2.5 text-xs text-ink dark:text-ink-dark space-y-2">
              <p className="leading-relaxed">
                พจนานุกรมในเครื่องทำงานแบบออฟไลน์ (0 Token) — ไม่ต้องใช้การ์ดจอ
                ใช้งานได้กับคอมพิวเตอร์หรือโน้ตบุ๊กทุกรุ่น ข้อมูลทั้งหมดเก็บไว้ในเครื่องนี้เท่านั้น (ชุดเริ่มต้นใช้พื้นที่ดิสก์ประมาณ{" "}
                {(() => {
                  const mb = formatDictionaryMegabytes(
                    dictStats?.starterApproxBytes || dictStats?.approxBytes || 0
                  );
                  return mb ? `${mb} MB` : "กำลังคำนวณ...";
                })()}
                ) สามารถเปิด/ปิดได้ตลอดเวลาในหน้าตั้งค่า
              </p>
              <button
                type="button"
                onClick={handleDismissDictInfo}
                className="kotoba-btn focus-ring text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1"
              >
                รับทราบ
              </button>
            </div>
          )}

          {/* Stats Summary or Unavailable Neutral Message */}
          {dictStats && !dictStats.available ? (
            <p className="mt-3 text-xs text-ink-soft dark:text-ink-dark/60 rounded bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark px-3 py-2">
              เบราว์เซอร์ไม่รองรับ IndexedDB สำหรับพจนานุกรมในเครื่อง ระบบจะใช้การแปลปกติแทน
            </p>
          ) : (
            <div className="mt-3 grid grid-cols-3 gap-2">
              <div className="rounded bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark px-2.5 py-2">
                <p className="text-[11px] text-ink-soft dark:text-ink-dark/50">คำศัพท์ที่พร้อมใช้</p>
                <p className="text-sm font-medium text-ink dark:text-ink-dark mt-0.5">
                  {dictStats ? `${dictStats.totalEntries.toLocaleString()} คำ` : "—"}
                </p>
              </div>
              <div className="rounded bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark px-2.5 py-2">
                <p className="text-[11px] text-ink-soft dark:text-ink-dark/50">พื้นที่โดยประมาณ</p>
                <p className="text-sm font-medium text-ink dark:text-ink-dark mt-0.5">
                  {dictStats ? formatDictionaryBytes(dictStats.approxBytes) : "—"}
                </p>
              </div>
              <div className="rounded bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark px-2.5 py-2">
                <p className="text-[11px] text-ink-soft dark:text-ink-dark/50">ประหยัด API แล้ว</p>
                <p className="text-sm font-medium text-ai-700 dark:text-ai-200 mt-0.5">
                  {dictStats ? `${dictStats.totalHits.toLocaleString()} ครั้ง` : "—"}
                </p>
              </div>
            </div>
          )}

          {/* Actions */}
          <input
            ref={dictImportFileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleImportDictFile(e)}
            className="hidden"
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={dictImporting || (dictStats !== null && !dictStats.available)}
              onClick={() => {
                setDictManagerInitialTab("installed");
                setDictManagerOpen(true);
              }}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ink dark:text-ink-dark border border-line dark:border-line-dark rounded px-3 py-1.5 hover:bg-surface dark:hover:bg-surface-dark disabled:opacity-50"
            >
              <BookOpen size={13} /> จัดการชุดพจนานุกรม
            </button>
            <button
              type="button"
              disabled={dictImporting || (dictStats !== null && !dictStats.available)}
              onClick={() => dictImportFileInputRef.current?.click()}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ink dark:text-ink-dark border border-line dark:border-line-dark rounded px-3 py-1.5 hover:bg-surface dark:hover:bg-surface-dark disabled:opacity-50"
            >
              {dictImporting ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Upload size={13} />
              )}
              นำเข้า Pack (.json)
            </button>
            <button
              type="button"
              disabled={dictImporting || (dictStats !== null && !dictStats.available)}
              onClick={() => {
                setDictManagerInitialTab("catalog");
                setDictManagerOpen(true);
              }}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1.5 disabled:opacity-50"
            >
              <Download size={13} /> ดาวน์โหลด Pack
            </button>
            <button
              type="button"
              onClick={() => setGrammarRefOpen(true)}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ink dark:text-ink-dark border border-line dark:border-line-dark rounded px-3 py-1.5 hover:border-ai-300 dark:hover:border-ai-500"
            >
              <BookMarked size={13} /> คู่มือไวยากรณ์ N5–N1
            </button>
          </div>

          {dictImporting && (
            <div className="mt-3 rounded border border-ai-200 dark:border-ai-700/60 bg-ai-50/60 dark:bg-ai-700/15 px-3 py-2 text-xs text-ink dark:text-ink-dark flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                <Loader2 size={13} className="animate-spin text-ai-600 dark:text-ai-300" />
                กำลังนำเข้าชุดพจนานุกรม...
              </span>
              {dictImportProgress && dictImportProgress.total > 0 && (
                <span className="font-mono text-[11px] text-ink-soft dark:text-ink-dark/60">
                  {dictImportProgress.written.toLocaleString()} /{" "}
                  {dictImportProgress.total.toLocaleString()} คำ
                </span>
              )}
            </div>
          )}

          {dictPendingCollision && (
            <div className="kotoba-reveal mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs space-y-2">
              <div className="flex items-start gap-2 text-ink dark:text-ink-dark">
                <AlertTriangle size={14} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <p>
                  พบชุดพจนานุกรมรหัส <code className="font-mono">{dictPendingCollision.packId}</code>{" "}
                  อยู่ในเครื่องแล้ว ต้องการแทนที่ด้วย “{dictPendingCollision.fileName}” (
                  {dictPendingCollision.entryCount.toLocaleString()} คำ) หรือไม่?
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={dictImporting}
                  onClick={() => void executeDictImport(dictPendingCollision.rawText, true)}
                  className="kotoba-btn focus-ring text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1 disabled:opacity-50"
                >
                  แทนที่ชุดเดิม
                </button>
                <button
                  type="button"
                  disabled={dictImporting}
                  onClick={() => setDictPendingCollision(null)}
                  className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/70 rounded px-2 py-1"
                >
                  ยกเลิก
                </button>
              </div>
            </div>
          )}

          {dictImportReport && (
            <div
              className={`kotoba-reveal mt-3 rounded border px-3 py-2 text-xs space-y-1 ${
                dictImportReport.ok
                  ? "border-emerald-500/40 bg-emerald-500/10 text-ink dark:text-ink-dark"
                  : "border-vermilion/40 bg-vermilion/10 text-vermilion"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="font-medium">{dictImportReport.summaryText}</span>
                <button
                  type="button"
                  onClick={() => setDictImportReport(null)}
                  aria-label="ปิดรายงานการนำเข้า"
                  className="kotoba-btn focus-ring p-0.5 rounded opacity-70 hover:opacity-100"
                >
                  <X size={12} />
                </button>
              </div>
              {dictImportReport.errors.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] opacity-90">
                  {dictImportReport.errors.map((err, idx) => (
                    <li key={idx}>{err}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <DictionaryManagerModal
          open={dictManagerOpen}
          initialTab={dictManagerInitialTab}
          onClose={() => setDictManagerOpen(false)}
          onChanged={() => void refreshDictStats()}
          dictionaryEnabled={dictEnabled}
        />

        {/* Local AI Engine (Zero-Token Mode) Card */}
        <div className="border border-line dark:border-line-dark rounded-lg p-4 mt-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-sm text-ink dark:text-ink-dark flex items-center gap-1.5">
                <Cpu size={14} className="text-ai-600 dark:text-ai-300" />
                Local AI Engine (Ollama / LM Studio)
              </p>
              <p className="text-xs text-ink-soft dark:text-ink-dark/50 mt-1">
                ใช้คอมพิวเตอร์ของคุณแปลประโยคยาวและคำศัพท์ใหม่แบบออฟไลน์ (0 Token) ผ่าน{" "}
                <code className="font-mono text-[11px]">127.0.0.1</code> /{" "}
                <code className="font-mono text-[11px]">localhost</code>
              </p>
            </div>
            <span className="shrink-0 text-[10px] px-2 py-0.5 rounded-full border border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300 font-medium">
              Zero-Token
            </span>
          </div>

          {/* Master ON/OFF Toggle */}
          <div className="mt-3 flex items-center justify-between gap-3 rounded bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark px-3 py-2">
            <div>
              <span className="text-xs font-medium text-ink dark:text-ink-dark block">
                เปิดใช้งาน Local AI Mode (Zero-Token)
              </span>
              <span className="text-[11px] text-ink-soft dark:text-ink-dark/55">
                {localAiSettings.enabled
                  ? "กำลังใช้โมเดล AI ในเครื่องสำหรับประโยคที่ไม่พบในแคช/พจนานุกรม"
                  : "ปิดอยู่ — แปลประโยคใหม่ด้วย Gemini API ตามปกติ (ไม่กิน RAM/GPU เพิ่ม)"}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={localAiSettings.enabled}
              aria-label="เปิดใช้งาน Local AI Mode (Zero-Token)"
              onClick={handleToggleLocalAiEnabled}
              className={`kotoba-btn focus-ring relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                localAiSettings.enabled
                  ? "bg-ai-600 border-ai-600"
                  : "bg-slate-300 border-slate-400/80 dark:bg-slate-600/80 dark:border-slate-500"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-sm ring-1 ring-black/10 transition-transform ${
                  localAiSettings.enabled ? "translate-x-4" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>

          {/* Provider Presets */}
          <div className="mt-3">
            <p className="text-[11px] text-ink-soft dark:text-ink-dark/55 mb-1.5">
              โปรแกรมรันโมเดลในเครื่อง (Preset)
            </p>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "ollama", label: "Ollama (11434)" },
                  { id: "lmstudio", label: "LM Studio (1234)" },
                  { id: "custom", label: "Custom Localhost" },
                ] as const
              ).map((preset) => {
                const active = localAiSettings.preset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectLocalAiPreset(preset.id)}
                    className={`kotoba-btn focus-ring text-xs px-3 py-1.5 rounded border transition-colors ${
                      active
                        ? "bg-ai-600 text-white border-ai-600 font-medium"
                        : "border-line dark:border-line-dark text-ink dark:text-ink-dark hover:bg-surface dark:hover:bg-surface-dark"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Loopback Endpoint URL & Connection Test */}
          <div className="mt-3 space-y-1.5">
            <label
              htmlFor="local-ai-endpoint-input"
              className="block text-[11px] text-ink-soft dark:text-ink-dark/55"
            >
              ที่อยู่เซิร์ฟเวอร์ในเครื่อง (รองรับเฉพาะ http://127.0.0.1:&lt;port&gt; หรือ
              http://localhost:&lt;port&gt;)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="local-ai-endpoint-input"
                type="text"
                value={localAiUrlInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setLocalAiUrlInput(val);
                  if (localAiSettings.preset !== "custom") {
                    setLocalAiSettings(saveLocalAiSettings({ preset: "custom" }));
                  }
                }}
                placeholder={LOCAL_AI_PRESETS.ollama}
                spellCheck={false}
                className="focus-ring flex-1 min-w-[200px] text-xs font-mono bg-surface dark:bg-surface-dark/70 border border-line dark:border-line-dark rounded px-2.5 py-1.5 text-ink dark:text-ink-dark"
              />
              <button
                type="button"
                disabled={localAiProbing}
                onClick={() => void handleTestLocalAiConnection()}
                className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
              >
                {localAiProbing ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Wifi size={13} />
                )}
                {localAiProbing
                  ? "กำลังตรวจสอบการเชื่อมต่อ..."
                  : "ทดสอบการเชื่อมต่อ & โหลดรายชื่อโมเดล"}
              </button>
            </div>

            {localAiStatusMsg && (
              <div
                className={`kotoba-reveal mt-1.5 flex items-start gap-1.5 rounded border px-2.5 py-1.5 text-xs ${
                  localAiStatusMsg.ok
                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-vermilion/35 bg-vermilion/10 text-vermilion"
                }`}
              >
                {localAiStatusMsg.ok ? (
                  <CheckCircle2 size={13} className="shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                )}
                <span>{localAiStatusMsg.text}</span>
              </div>
            )}
          </div>

          {/* Model Selection */}
          <div className="mt-3 space-y-1.5">
            <label
              htmlFor="local-ai-model-select"
              className="block text-[11px] text-ink-soft dark:text-ink-dark/55"
            >
              โมเดลที่ใช้แปล (Model)
            </label>
            {localAiModels.length > 0 ? (
              <select
                id="local-ai-model-select"
                value={localAiSettings.model}
                onChange={(e) => handleLocalAiModelChange(e.target.value)}
                className="focus-ring w-full text-xs font-mono bg-surface dark:bg-surface-dark/70 border border-line dark:border-line-dark rounded px-2.5 py-1.5 text-ink dark:text-ink-dark"
              >
                <option value="">-- เลือกโมเดล --</option>
                {localAiSettings.model &&
                  !localAiModels.includes(localAiSettings.model) && (
                    <option value={localAiSettings.model}>
                      {localAiSettings.model} (บันทึกไว้ก่อนหน้า)
                    </option>
                  )}
                {localAiModels.map((modelId) => (
                  <option key={modelId} value={modelId}>
                    {modelId}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="local-ai-model-select"
                type="text"
                value={localAiSettings.model}
                onChange={(e) => handleLocalAiModelChange(e.target.value)}
                placeholder="กดทดสอบการเชื่อมต่อเพื่อโหลดรายชื่อ หรือพิมพ์ชื่อโมเดล เช่น gemma3:12b"
                spellCheck={false}
                className="focus-ring w-full text-xs font-mono bg-surface dark:bg-surface-dark/70 border border-line dark:border-line-dark rounded px-2.5 py-1.5 text-ink dark:text-ink-dark"
              />
            )}
          </div>

          <OllamaModelDownloader
            baseUrl={localAiUrlInput}
            preset={localAiSettings.preset}
            selectedModel={localAiSettings.model}
            installedModels={localAiModels}
            ollamaConnected={localAiStatusMsg === null ? null : localAiStatusMsg.ok}
            hardwareInfo={systemHardwareInfo}
            onSelectModel={(modelId) => {
              const next = saveLocalAiSettings({
                model: modelId,
                enabled: true,
                warningAcknowledged: true,
              });
              setLocalAiSettings(next);
            }}
            onModelInstalled={async (modelId) => {
              const next = saveLocalAiSettings({
                model: modelId,
                enabled: true,
                warningAcknowledged: true,
                baseUrl: localAiUrlInput.trim() || LOCAL_AI_PRESETS.ollama,
              });
              setLocalAiSettings(next);
              setLocalAiModels((prev) => (prev.includes(modelId) ? prev : [modelId, ...prev]));
              await handleTestLocalAiConnection();
            }}
            onRecheckConnection={() => void handleTestLocalAiConnection()}
          />

          {/* Explicit Gemini Fallback Toggle (Default OFF) */}
          <div className="mt-3 flex items-center justify-between gap-3 rounded bg-surface dark:bg-surface-dark/70 border border-line/70 dark:border-line-dark px-3 py-2">
            <div>
              <span className="text-xs font-medium text-ink dark:text-ink-dark block">
                สลับไปใช้ Gemini API อัตโนมัติเมื่อ Local AI ไม่ตอบสนอง
              </span>
              <span className="text-[11px] text-ink-soft dark:text-ink-dark/55">
                ค่าเริ่มต้นคือ ปิด (Zero-Token เข้มงวด — จะไม่ใช้โควตา Gemini โดยไม่แจ้งเตือนหากไม่ได้เปิด
                Ollama / LM Studio)
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={localAiSettings.fallbackToGemini}
              aria-label="สลับไปใช้ Gemini API อัตโนมัติเมื่อ Local AI ไม่ตอบสนอง"
              onClick={handleToggleLocalAiFallback}
              className={`kotoba-btn focus-ring relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                localAiSettings.fallbackToGemini
                  ? "bg-ai-600 border-ai-600"
                  : "bg-slate-300 border-slate-400/80 dark:bg-slate-600/80 dark:border-slate-500"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-sm ring-1 ring-black/10 transition-transform ${
                  localAiSettings.fallbackToGemini ? "translate-x-4" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>

          {/* View Hardware Recommendations Action */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setLocalAiHardwareModal("info")}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ink dark:text-ink-dark border border-line dark:border-line-dark rounded px-3 py-1.5 hover:bg-surface dark:hover:bg-surface-dark"
            >
              <Info size={13} /> ดูสเปกคอมที่แนะนำ (3 ระดับ)
            </button>
            {localAiSettings.enabled && !localAiSettings.model.trim() && (
              <span className="text-[11px] text-amber-600 dark:text-amber-400">
                ยังไม่ได้เลือกโมเดล — กรุณากดโหลดรายชื่อโมเดลก่อนใช้งาน
              </span>
            )}
          </div>
        </div>
      </section>
      )}

      {/* Category 6: Data */}
      {activeCategory === "data" && (
      <section className="kotoba-reveal">
        <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-3">
          Data
        </h3>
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
      )}

      <LocalAiHardwareModal
        open={localAiHardwareModal !== null}
        mode={localAiHardwareModal ?? "info"}
        hardwareInfo={systemHardwareInfo}
        onClose={() => setLocalAiHardwareModal(null)}
        onConfirmEnable={handleConfirmEnableLocalAi}
      />

      <GrammarReferenceModal
        open={grammarRefOpen}
        onClose={() => setGrammarRefOpen(false)}
      />
    </>
  );
}
