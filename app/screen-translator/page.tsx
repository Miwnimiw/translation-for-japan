"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlignCenter,
  AlignLeft,
  Cable,
  Camera,
  Check,
  Clipboard,
  Eye,
  EyeOff,
  Gamepad2,
  History,
  Languages,
  Layers,
  Loader2,
  Lock,
  Monitor,
  MonitorPlay,
  Pause,
  Pin,
  Play,
  Plus,
  RotateCcw,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Unlock,
  Volume2,
} from "lucide-react";
import OverlaySurface from "@/components/screen-translator/OverlaySurface";
import AnkiTtsPanels from "@/components/screen-translator/AnkiTtsPanels";
import HookBridgePanel from "@/components/screen-translator/HookBridgePanel";
import HistoryVocabPanel from "@/components/screen-translator/HistoryVocabPanel";
import {
  broadcastScreenTranslatorMessage,
  clearScreenTranslatorHistory,
  DEFAULT_SCREEN_TRANSLATOR_SETTINGS,
  deleteGameProfile,
  deleteScreenTranslatorHistoryEntry,
  extractScreenTranslatorSpeaker,
  getGameProfiles,
  getScreenTranslatorHistory,
  getScreenTranslatorSettings,
  prepareScreenTranslatorText,
  pushScreenTranslatorHistory,
  saveGameProfile,
  saveScreenTranslatorSettings,
  subscribeScreenTranslatorMessages,
  translateForScreenTranslator,
  updateScreenTranslatorHistoryEntry,
  type ScreenTranslatorEngine,
  type ScreenTranslatorEntry,
  type ScreenTranslatorGameProfile,
  type ScreenTranslatorRuleKind,
  type ScreenTranslatorSecondaryEngine,
  type ScreenTranslatorSettings,
  type ScreenTranslatorSourceLang,
  type ScreenTranslatorStreamPreview,
} from "@/lib/screen-translator";
import { generateId } from "@/lib/id";

type DashboardCategoryId =
  | "core"
  | "translation"
  | "display"
  | "processing"
  | "tts-anki"
  | "history";

type CoreInputSubTab = "ocr" | "hook" | "clipboard";

const COLOR_SWATCHES = [
  "#FFFFFF",
  "#F8FAFC",
  "#FDE68A",
  "#7DD3FC",
  "#86EFAC",
  "#FDA4AF",
];

export default function ScreenTranslatorPage() {
  const [activeCategory, setActiveCategory] = useState<DashboardCategoryId>("core");
  const [coreSubTab, setCoreSubTab] = useState<CoreInputSubTab>("ocr");

  const [isElectron, setIsElectron] = useState(false);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [ocrWatch, setOcrWatch] = useState<DesktopScreenOcrWatchState | null>(null);
  const [scanningNow, setScanningNow] = useState(false);
  const [settings, setSettings] = useState<ScreenTranslatorSettings>(
    DEFAULT_SCREEN_TRANSLATOR_SETTINGS
  );
  const [history, setHistory] = useState<ScreenTranslatorEntry[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Manual quick test / translate input
  const [testInput, setTestInput] = useState("");
  const [translating, setTranslating] = useState(false);
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [streamingPreview, setStreamingPreview] =
    useState<ScreenTranslatorStreamPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Glossary / Replace rule form
  const [ruleFind, setRuleFind] = useState("");
  const [ruleReplace, setRuleReplace] = useState("");
  const [ruleKind, setRuleKind] = useState<ScreenTranslatorRuleKind>("glossary");
  const [ruleIsRegex, setRuleIsRegex] = useState(false);

  // Phase 3: Per-Game Profiles & Active Window (.exe) state
  const [profiles, setProfiles] = useState<ScreenTranslatorGameProfile[]>([]);
  const [lastActiveWindow, setLastActiveWindow] = useState<DesktopActiveGameWindowInfo | null>(null);
  const [profileNameInput, setProfileNameInput] = useState("");
  const [profileProcessInput, setProfileProcessInput] = useState("");

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const initialSettings = getScreenTranslatorSettings();
    setSettings(initialSettings);
    setHistory(getScreenTranslatorHistory());
    setProfiles(getGameProfiles());

    const api = typeof window !== "undefined" ? window.electronAPI : undefined;
    const electronFlag = Boolean(api?.isElectron);
    setIsElectron(electronFlag);

    if (electronFlag && api?.getLastActiveGameWindow) {
      void api.getLastActiveGameWindow().then((info) => {
        if (info) setLastActiveWindow(info);
      });
    }
    const offActiveWindow = api?.onActiveGameWindowChanged?.((info) => {
      setLastActiveWindow(info);
    });

    if (electronFlag && api?.getScreenOverlayState) {
      void api.getScreenOverlayState().then((st) => {
        if (!st) return;
        setOverlayOpen(st.open);
        if (st.clipboardWatch !== initialSettings.clipboardAutoTranslate) {
          void api.setScreenOverlayClipboardWatch?.(initialSettings.clipboardAutoTranslate);
        }
        if (st.clickThrough !== initialSettings.clickThrough) {
          void api.setScreenOverlayClickThrough?.(initialSettings.clickThrough);
        }
      });
    }
    if (electronFlag && api?.getScreenOcrWatchState) {
      void api.getScreenOcrWatchState().then((ws) => {
        if (ws) setOcrWatch(ws);
      });
    }

    const offOcrWatch = api?.onScreenOcrWatchStateChanged?.((ws) => {
      setOcrWatch(ws);
    });

    const offOverlay = api?.onScreenOverlayStateChanged?.((st) => {
      setOverlayOpen(st.open);
      setSettings((prev) => {
        if (
          prev.clickThrough === st.clickThrough &&
          prev.clipboardAutoTranslate === st.clipboardWatch
        ) {
          return prev;
        }
        return saveScreenTranslatorSettings({
          clickThrough: st.clickThrough,
          clipboardAutoTranslate: st.clipboardWatch,
        });
      });
    });

    const unsubBroadcast = subscribeScreenTranslatorMessages((msg) => {
      if (msg.type === "settings-updated") {
        setSettings(msg.settings);
      } else if (msg.type === "stream-update") {
        setStreamingPreview(msg.preview);
      } else if (msg.type === "entry-added") {
        setStreamingPreview(null);
        setHistory(getScreenTranslatorHistory());
        setSelectedIndex(0);
      } else if (msg.type === "entry-updated") {
        setStreamingPreview(null);
        setHistory(getScreenTranslatorHistory());
      } else if (msg.type === "entry-deleted") {
        const nextList = getScreenTranslatorHistory();
        setHistory(nextList);
        setSelectedIndex((i) => Math.max(0, Math.min(i, Math.max(0, nextList.length - 1))));
      } else if (msg.type === "profiles-updated") {
        setProfiles(msg.profiles);
      } else if (msg.type === "select-entry") {
        const list = getScreenTranslatorHistory();
        setHistory(list);
        const idx = list.findIndex((item) => item.id === msg.entryId);
        if (idx >= 0) setSelectedIndex(idx);
      } else if (msg.type === "status-update") {
        setTranslating(msg.translating);
        setError(msg.error);
        setPendingText(msg.pendingText ?? null);
        if (!msg.translating) setStreamingPreview(null);
      } else if (msg.type === "history-cleared") {
        setStreamingPreview(null);
        setHistory([]);
        setSelectedIndex(0);
      }
    });

    return () => {
      offOverlay?.();
      offOcrWatch?.();
      offActiveWindow?.();
      unsubBroadcast();
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, []);

  function updateSetting<K extends keyof ScreenTranslatorSettings>(
    key: K,
    value: ScreenTranslatorSettings[K]
  ) {
    const next = saveScreenTranslatorSettings({ [key]: value } as Partial<ScreenTranslatorSettings>);
    setSettings(next);
    if (key === "clipboardAutoTranslate") {
      void window.electronAPI?.setScreenOverlayClipboardWatch?.(Boolean(value));
    } else if (key === "clickThrough") {
      void window.electronAPI?.setScreenOverlayClickThrough?.(Boolean(value));
    } else if (key === "sourceLanguage" && (value === "Japanese" || value === "English")) {
      void window.electronAPI?.updateScreenOcrWatchConfig?.({ language: value });
    }
  }

  async function handleToggleOcrWatch() {
    const api = window.electronAPI;
    if (!api?.toggleScreenOcrWatch) return;
    const wasRunning = Boolean(ocrWatch?.running);
    const next = await api.toggleScreenOcrWatch();
    if (next) setOcrWatch(next);
    if (!wasRunning && !overlayOpen && api.openScreenOverlay) {
      const ov = await api.openScreenOverlay();
      if (ov) setOverlayOpen(ov.open);
    }
  }

  async function handleScanOcrNow() {
    const api = window.electronAPI;
    if (!api?.scanScreenOcrNow || scanningNow) return;
    setScanningNow(true);
    try {
      const next = await api.scanScreenOcrNow();
      if (next) setOcrWatch(next);
    } finally {
      setScanningNow(false);
    }
  }

  async function handleToggleOverlay() {
    const api = window.electronAPI;
    if (!api?.toggleScreenOverlay) return;
    const st = await api.toggleScreenOverlay();
    if (st) {
      setOverlayOpen(st.open);
      if (st.open && settings.clipboardAutoTranslate && !st.clipboardWatch) {
        void api.setScreenOverlayClipboardWatch?.(true);
      }
    }
  }

  async function handleManualTranslate(
    overrideText?: string,
    options?: { bypassCache?: boolean }
  ) {
    const raw = (overrideText ?? testInput).trim();
    if (!raw || translating) return;

    const speakerExtracted = extractScreenTranslatorSpeaker(raw, settings);
    const prepared = prepareScreenTranslatorText(speakerExtracted.dialogue, settings);
    if (!prepared.accepted) {
      setError(
        prepared.reason === "too_long"
          ? "ข้อความยาวเกิน 600 ตัวอักษร กรุณาย่อข้อความให้สั้นลง"
          : "ไม่พบข้อความภาษาญี่ปุ่นหรืออังกฤษที่อ่านได้"
      );
      return;
    }

    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setTranslating(true);
    setError(null);
    setPendingText(prepared.cleanedText);
    setStreamingPreview(null);
    broadcastScreenTranslatorMessage({ type: "stream-update", preview: null });
    broadcastScreenTranslatorMessage({
      type: "status-update",
      translating: true,
      error: null,
      pendingText: prepared.cleanedText,
    });

    const activeProfile = settings.activeProfileId
      ? profiles.find((p) => p.id === settings.activeProfileId) ?? null
      : null;

    let pushedProgressive = false;
    try {
      const recentContext = history
        .slice(0, 3)
        .map((item) => item.cleanedText)
        .reverse();

      const entry = await translateForScreenTranslator({
        rawText: raw,
        cleanedText: prepared.cleanedText,
        source: "manual",
        settings,
        recentContext,
        glossaryPairs: prepared.glossaryPairs,
        profileName: activeProfile?.name ?? null,
        speaker: speakerExtracted.speaker,
        bypassCache: options?.bypassCache,
        signal: controller.signal,
        onStreamPreview: (preview) => {
          if (controller.signal.aborted) return;
          setStreamingPreview(preview);
          broadcastScreenTranslatorMessage({ type: "stream-update", preview });
        },
        onProgressiveEntry: (partial) => {
          if (controller.signal.aborted) return;
          pushedProgressive = true;
          setStreamingPreview(null);
          broadcastScreenTranslatorMessage({ type: "stream-update", preview: null });
          const updated = pushScreenTranslatorHistory(partial, settings.maxHistory);
          setHistory(updated);
          setSelectedIndex(0);
        },
      });

      if (controller.signal.aborted) return;
      setStreamingPreview(null);
      broadcastScreenTranslatorMessage({ type: "stream-update", preview: null });
      const updated = pushedProgressive
        ? updateScreenTranslatorHistoryEntry(entry)
        : pushScreenTranslatorHistory(entry, settings.maxHistory);
      setHistory(updated);
      if (!pushedProgressive) setSelectedIndex(0);
      broadcastScreenTranslatorMessage({ type: "cache-updated" });
      broadcastScreenTranslatorMessage({
        type: "status-update",
        translating: false,
        error: null,
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : "แปลข้อความไม่สำเร็จ";
      setError(message);
      setStreamingPreview(null);
      broadcastScreenTranslatorMessage({ type: "stream-update", preview: null });
      broadcastScreenTranslatorMessage({
        type: "status-update",
        translating: false,
        error: message,
      });
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setTranslating(false);
        setPendingText(null);
      }
    }
  }

  function handleAddRule() {
    const find = ruleFind.trim();
    if (!find) return;
    const isFilter = ruleKind === "filter" || ruleIsRegex || !ruleReplace.trim();
    const nextRules = [
      ...settings.customReplaceRules,
      {
        id: generateId("rule"),
        find,
        replace: ruleReplace,
        isRegex: isFilter ? ruleIsRegex : false,
        kind: isFilter ? ("filter" as const) : ("glossary" as const),
        enabled: true,
      },
    ];
    updateSetting("customReplaceRules", nextRules);
    setRuleFind("");
    setRuleReplace("");
    setRuleIsRegex(false);
  }

  function handleSaveCurrentAsGameProfile(procOverride?: string, nameOverride?: string) {
    const proc = (procOverride ?? profileProcessInput).trim();
    if (!proc) return;
    const label = (nameOverride ?? profileNameInput).trim() || proc.replace(/\.exe$/i, "");
    const existingMatch = profiles.find(
      (p) =>
        p.processName.toLowerCase() ===
        (proc.toLowerCase().endsWith(".exe") ? proc.toLowerCase() : `${proc.toLowerCase()}.exe`)
    );
    const id = existingMatch?.id ?? generateId("prof");
    const nextList = saveGameProfile({
      id,
      name: label,
      processName: proc,
      sourceLanguage: settings.sourceLanguage,
      ocrMode: ocrWatch?.ocrMode ?? "windows",
      primaryEngine: settings.primaryEngine,
      secondaryEngine: settings.secondaryEngine,
      regions: ocrWatch?.regions ?? [],
      customReplaceRules: settings.customReplaceRules,
    });
    setProfiles(nextList);
    updateSetting("activeProfileId", id);
    setProfileNameInput("");
    setProfileProcessInput("");
  }

  function handleApplyGameProfile(profile: ScreenTranslatorGameProfile) {
    const next = saveScreenTranslatorSettings({
      activeProfileId: profile.id,
      sourceLanguage: profile.sourceLanguage,
      primaryEngine: profile.primaryEngine,
      secondaryEngine: profile.secondaryEngine,
      customReplaceRules: profile.customReplaceRules,
    });
    setSettings(next);
    void window.electronAPI?.updateScreenOcrWatchConfig?.({
      ocrMode: profile.ocrMode,
      language: profile.sourceLanguage === "English" ? "English" : "Japanese",
    });
    if (profile.regions.length > 0) {
      void window.electronAPI?.setScreenOcrRegions?.(profile.regions);
    }
  }

  function handleDeleteGameProfile(id: string) {
    const nextList = deleteGameProfile(id);
    setProfiles(nextList);
    if (settings.activeProfileId === id) {
      updateSetting("activeProfileId", null);
    }
  }

  function handleToggleRule(id: string) {
    const nextRules = settings.customReplaceRules.map((r) =>
      r.id === id ? { ...r, enabled: !r.enabled } : r
    );
    updateSetting("customReplaceRules", nextRules);
  }

  function handleDeleteRule(id: string) {
    const nextRules = settings.customReplaceRules.filter((r) => r.id !== id);
    updateSetting("customReplaceRules", nextRules);
  }

  function handleResetDisplayDefaults() {
    const next = saveScreenTranslatorSettings({
      overlayOpacity: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.overlayOpacity,
      autoHideToolbar: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.autoHideToolbar,
      fontSize: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.fontSize,
      originalFontSize: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.originalFontSize,
      originalColor: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.originalColor,
      translatedColor: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.translatedColor,
      textAlign: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.textAlign,
      showProviderBadge: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.showProviderBadge,
      showOriginal: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.showOriginal,
      showReading: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.showReading,
      textStroke: DEFAULT_SCREEN_TRANSLATOR_SETTINGS.textStroke,
    });
    setSettings(next);
  }

  const currentEntry = history[selectedIndex] ?? null;

  const categories: Array<{
    id: DashboardCategoryId;
    label: string;
    desc: string;
    icon: typeof Settings2;
    badge?: string;
    activeDot?: boolean;
  }> = [
    {
      id: "core",
      label: "การตั้งค่าหลัก",
      desc: "ภาษา · OCR · Hook · Clipboard",
      icon: Settings2,
      activeDot: Boolean(ocrWatch?.running || settings.clipboardAutoTranslate),
    },
    {
      id: "translation",
      label: "เครื่องมือแปลภาษา",
      desc: "AI · Google/Bing Free · เทียบคู่",
      icon: Languages,
      badge: settings.secondaryEngine !== "none" ? "2 เครื่อง" : undefined,
    },
    {
      id: "display",
      label: "การแสดงผล Overlay",
      desc: "ตัวอย่างสด · สี · ขนาด · จัดวาง",
      icon: Monitor,
    },
    {
      id: "processing",
      label: "กรองข้อความ & เกม",
      desc: "Glossary · Regex · โปรไฟล์ .exe",
      icon: SlidersHorizontal,
      badge:
        profiles.length + settings.customReplaceRules.length > 0
          ? String(profiles.length + settings.customReplaceRules.length)
          : undefined,
    },
    {
      id: "tts-anki",
      label: "เสียงอ่าน & Anki",
      desc: "TTS · VOICEVOX · AnkiConnect",
      icon: Volume2,
    },
    {
      id: "history",
      label: "ประวัติ & ทดสอบ",
      desc: "ทดสอบส่งข้อความ · บทสนทนา",
      icon: History,
      badge: history.length > 0 ? String(history.length) : undefined,
    },
  ];

  const liveOverlayPreviewBlock = (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft dark:text-ink-dark/60">
        <span className="font-medium text-ink dark:text-ink-dark">
          ตัวอย่างหน้าต่าง Overlay สด (ชี้คำญี่ปุ่นเพื่อดูคำแปล 0 Token ได้เลย)
        </span>
        {overlayOpen && (
          <span className="text-emerald-600 dark:text-emerald-400 font-medium">
            ● Floating Overlay กำลังแสดงบนหน้าจอ
          </span>
        )}
      </div>
      <div className="rounded-xl p-3 bg-gradient-to-br from-slate-800 via-indigo-950 to-slate-900 border border-line dark:border-line-dark">
        <OverlaySurface
          settings={settings}
          entry={currentEntry}
          streamingPreview={streamingPreview}
          historyIndex={selectedIndex}
          historyTotal={history.length}
          translating={translating}
          pendingText={pendingText}
          error={error}
          ocrWatchRunning={Boolean(ocrWatch?.running)}
          ocrWatchStatus={ocrWatch?.status ?? "idle"}
          hasPinnedRegions={(ocrWatch?.regions.length ?? 0) > 0}
          framesVisible={Boolean(ocrWatch?.framesVisible)}
          onReloadEntry={(target) =>
            void handleManualTranslate(target.rawText || target.cleanedText, { bypassCache: true })
          }
          onPinOcrRegion={
            isElectron ? () => void window.electronAPI?.selectScreenOcrRegion?.() : undefined
          }
          onToggleFramesVisible={
            isElectron
              ? () =>
                  void window.electronAPI?.setScreenOcrFramesVisible?.(!ocrWatch?.framesVisible)
              : undefined
          }
          onScanOcrNow={isElectron ? () => void handleScanOcrNow() : undefined}
          onToggleOcrWatch={isElectron ? () => void handleToggleOcrWatch() : undefined}
          onPrevHistory={() => setSelectedIndex((i) => Math.min(history.length - 1, i + 1))}
          onNextHistory={() => setSelectedIndex((i) => Math.max(0, i - 1))}
          onDeleteHistoryEntry={(entryId) => {
            const nextList = deleteScreenTranslatorHistoryEntry(entryId);
            setHistory(nextList);
            setSelectedIndex((i) =>
              Math.max(0, Math.min(i, Math.max(0, nextList.length - 1)))
            );
          }}
          onClearAllHistory={() => {
            clearScreenTranslatorHistory();
            setHistory([]);
            setSelectedIndex(0);
          }}
          onTogglePause={() =>
            updateSetting("clipboardAutoTranslate", !settings.clipboardAutoTranslate)
          }
          onToggleClickThrough={() => updateSetting("clickThrough", !settings.clickThrough)}
        />
      </div>
    </div>
  );

  const quickTestInputBlock = (
    <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor="st-quick-input"
          className="text-xs font-semibold text-ink dark:text-ink-dark"
        >
          ทดสอบส่งข้อความขึ้น Overlay (ผ่าน Auto-Clean + Speaker + Glossary + Cache/AI)
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const sample = "【アリス】「昨日友達と寿司を食べちゃった。」▼";
              setTestInput(sample);
              void handleManualTranslate(sample);
            }}
            disabled={translating}
            className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium text-ai-700 dark:text-ai-200 hover:underline disabled:opacity-50"
          >
            <Sparkles size={12} />
            ลองประโยคเกมตัวอย่าง
          </button>
        </div>
      </div>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          id="st-quick-input"
          type="text"
          value={testInput}
          onChange={(e) => setTestInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleManualTranslate();
            }
          }}
          placeholder="พิมพ์หรือวางข้อความญี่ปุ่น/อังกฤษ เช่น 【アリス】「おはよう！」 หรือ こんにちはจิ"
          className="focus-ring flex-1 rounded-lg border border-line dark:border-line-dark bg-transparent px-3 py-2 text-sm text-ink dark:text-ink-dark font-jp"
        />
        <button
          type="button"
          disabled={translating || !testInput.trim()}
          onClick={() => void handleManualTranslate()}
          className="kotoba-btn focus-ring inline-flex items-center justify-center gap-1.5 rounded-lg bg-ai-600 hover:bg-ai-700 text-white px-4 py-2 text-xs font-medium disabled:opacity-50"
        >
          {translating ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
          แปลส่งขึ้น Overlay
        </button>
      </div>
    </section>
  );

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-5 lg:px-7 py-5 sm:py-8 space-y-5">
      {/* Persistent Compact Header & Quick Overlay Actions */}
      <header className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-line dark:border-line-dark">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl text-ink dark:text-ink-dark flex items-center gap-2">
              <MonitorPlay size={22} className="text-ai-600 dark:text-ai-300" />
              ScreenTranslator
            </h1>
            <span className="inline-flex items-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 px-2.5 py-0.5 text-[11px] font-medium">
              0-Token First · 228k คำ
            </span>
            {ocrWatch?.running && (
              <span className="inline-flex items-center rounded-full bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30 px-2 py-0.5 text-[10px] font-medium">
                ● Auto-OCR
              </span>
            )}
          </div>
          <p className="text-xs text-ink-soft dark:text-ink-dark/60 mt-0.5">
            เลือกหมวดหมู่ด้านซ้ายเพื่อปรับแต่งการแปลหน้าจอเกม, Overlay, ตัวกรองคำ, TTS และ Anki ได้อิสระ
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => updateSetting("clickThrough", !settings.clickThrough)}
            title={
              settings.clickThrough
                ? "ล็อกคลิกทะลุอยู่ — กดเพื่อปลดล็อก"
                : "กดเพื่อล็อกคลิกทะลุไปเล่นเกม"
            }
            className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
              settings.clickThrough
                ? "border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/75 hover:text-ink dark:hover:text-ink-dark"
            }`}
          >
            {settings.clickThrough ? <Lock size={13} /> : <Unlock size={13} />}
            {settings.clickThrough ? "ล็อกคลิกทะลุ" : "คลิกทะลุ"}
          </button>

          {isElectron ? (
            <>
              <button
                type="button"
                onClick={() => void handleToggleOverlay()}
                className={`kotoba-btn focus-ring inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs sm:text-sm font-medium shadow-sm transition-colors ${
                  overlayOpen
                    ? "bg-rose-600 hover:bg-rose-700 text-white"
                    : "bg-ai-600 hover:bg-ai-700 text-white"
                }`}
              >
                <MonitorPlay size={15} />
                {overlayOpen ? "ปิด Floating Overlay" : "เปิด Floating Overlay"}
              </button>
              <button
                type="button"
                onClick={() => void window.electronAPI?.resetScreenOverlayBounds?.()}
                title="รีเซ็ตตำแหน่งและขนาดหน้าต่าง Overlay กลับมากลางล่างหน้าจอ"
                className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-lg border border-line dark:border-line-dark px-2.5 py-2 text-xs text-ink-soft dark:text-ink-dark/70 hover:text-ink dark:hover:text-ink-dark"
              >
                <RotateCcw size={13} />
              </button>
            </>
          ) : (
            <span className="text-[11px] rounded-lg border border-ai-200 dark:border-ai-700 bg-ai-50/50 dark:bg-ai-700/15 px-3 py-1.5 text-ai-700 dark:text-ai-200">
              โหมดเบราว์เซอร์ (เปิดใน Kotoba Desktop เพื่อลอยทับเกม)
            </span>
          )}
        </div>
      </header>

      {/* Main 2-Column Categorized Workspace (Inner Sidebar + Focused Content Panel) */}
      <div className="grid grid-cols-[176px_minmax(0,1fr)] sm:grid-cols-[204px_minmax(0,1fr)] xl:grid-cols-[236px_minmax(0,1fr)] gap-3.5 sm:gap-5 items-start">
        {/* Left Sub-Navigation Menu */}
        <nav
          aria-label="หมวดหมู่ตั้งค่า ScreenTranslator"
          className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-2 sticky top-5"
        >
          <div className="flex flex-col gap-1">
            {categories.map((cat) => {
              const Icon = cat.icon;
              const isActive = activeCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategory(cat.id)}
                  className={`relative flex items-center gap-2.5 rounded-lg w-full px-2.5 sm:px-3 py-2.5 text-left transition-colors ${
                    isActive
                      ? "bg-ai-50 dark:bg-ai-700/25 text-ai-700 dark:text-ai-200 font-medium"
                      : "text-ink-soft dark:text-ink-dark/70 hover:bg-ink/[0.03] dark:hover:bg-white/[0.04] hover:text-ink dark:hover:text-ink-dark"
                  }`}
                >
                  {isActive && (
                    <span className="block absolute left-0 top-2 bottom-2 w-1 rounded-r bg-ai-600 dark:bg-ai-300" />
                  )}
                  <Icon
                    size={16}
                    className={`shrink-0 ${
                      isActive
                        ? "text-ai-600 dark:text-ai-300"
                        : "text-ink-soft dark:text-ink-dark/55"
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs sm:text-[13px] truncate">{cat.label}</span>
                      {cat.activeDot && (
                        <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />
                      )}
                    </div>
                    <p className="hidden sm:block text-[10px] text-ink-soft/80 dark:text-ink-dark/50 truncate mt-0.5">
                      {cat.desc}
                    </p>
                  </div>
                  {cat.badge && (
                    <span className="rounded-full bg-ai-500/15 text-ai-700 dark:text-ai-200 px-1.5 py-0.5 text-[10px] font-semibold shrink-0">
                      {cat.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        {/* Right Focused Content Area */}
        <main className="min-w-0 space-y-4">
          {/* ══════════════════════════════════════════════════════════════════
              CATEGORY 1: CORE SETTINGS (Language + Input Mode: OCR / HOOK / Clipboard)
             ══════════════════════════════════════════════════════════════════ */}
          {activeCategory === "core" && (
            <>
              {/* Language Settings Card */}
              <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-3">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-soft dark:text-ink-dark/65">
                  การตั้งค่าภาษา (Language Settings)
                </h2>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-line/80 dark:border-line-dark/80 px-3 py-2.5">
                    <span className="font-medium text-ink dark:text-ink-dark">ภาษาต้นทาง</span>
                    <div className="flex items-center gap-1">
                      {(["Japanese", "English", "auto"] as ScreenTranslatorSourceLang[]).map(
                        (lang) => (
                          <button
                            key={lang}
                            type="button"
                            onClick={() => updateSetting("sourceLanguage", lang)}
                            className={`kotoba-btn focus-ring rounded px-2.5 py-1 text-[11px] font-medium border ${
                              settings.sourceLanguage === lang
                                ? "bg-ai-600 border-ai-600 text-white"
                                : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70"
                            }`}
                          >
                            {lang === "Japanese" ? "ญี่ปุ่น (JP)" : lang === "English" ? "อังกฤษ (EN)" : "อัตโนมัติ"}
                          </button>
                        )
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-line/80 dark:border-line-dark/80 px-3 py-2.5">
                    <span className="font-medium text-ink dark:text-ink-dark">ภาษาปลายทาง</span>
                    <span className="rounded-md bg-ai-50 dark:bg-ai-700/20 border border-ai-200 dark:border-ai-700 px-3 py-1 text-[11px] font-medium text-ai-700 dark:text-ai-200">
                      ภาษาไทย (Thai)
                    </span>
                  </div>
                </div>
              </section>

              {/* Text Input Mode Selector (OCR / HOOK / Clipboard) */}
              <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-soft dark:text-ink-dark/65">
                    ช่องทางรับข้อความจากเกม (Text Input)
                  </h2>
                  <span className="text-[11px] text-ink-soft dark:text-ink-dark/55">
                    สามารถเปิดใช้หลายช่องทางพร้อมกัน หรือเลือกปรับแต่ละโหมดด้านล่าง
                  </span>
                </div>

                {/* 3 Quick Input Status Cards / Sub-Tab Switchers */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setCoreSubTab("ocr")}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      coreSubTab === "ocr"
                        ? "border-sky-500 bg-sky-500/10"
                        : "border-line dark:border-line-dark hover:border-sky-400/60"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Pin size={15} className="text-sky-600 dark:text-sky-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink dark:text-ink-dark">OCR</p>
                        <p className="text-[10px] text-ink-soft dark:text-ink-dark/60 truncate">
                          ปักหมุดกรอบจับภาพอัตโนมัติ
                        </p>
                      </div>
                    </div>
                    <span
                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                        ocrWatch?.running
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : "bg-ink/10 dark:bg-white/10 text-ink-soft dark:text-ink-dark/60"
                      }`}
                    >
                      {ocrWatch?.running ? "ON" : "OFF"}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setCoreSubTab("hook")}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      coreSubTab === "hook"
                        ? "border-violet-500 bg-violet-500/10"
                        : "border-line dark:border-line-dark hover:border-violet-400/60"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Cable size={15} className="text-violet-600 dark:text-violet-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink dark:text-ink-dark">HOOK</p>
                        <p className="text-[10px] text-ink-soft dark:text-ink-dark/60 truncate">
                          รับข้อความตรง Visual Novel
                        </p>
                      </div>
                    </div>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-700 dark:text-violet-300 shrink-0">
                      WS/HTTP
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setCoreSubTab("clipboard")}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      coreSubTab === "clipboard"
                        ? "border-emerald-500 bg-emerald-500/10"
                        : "border-line dark:border-line-dark hover:border-emerald-400/60"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Clipboard
                        size={15}
                        className="text-emerald-600 dark:text-emerald-400 shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink dark:text-ink-dark">
                          Clipboard
                        </p>
                        <p className="text-[10px] text-ink-soft dark:text-ink-dark/60 truncate">
                          ก๊อปข้อความแล้วแปลทันที
                        </p>
                      </div>
                    </div>
                    <span
                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                        settings.clipboardAutoTranslate
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : "bg-ink/10 dark:bg-white/10 text-ink-soft dark:text-ink-dark/60"
                      }`}
                    >
                      {settings.clipboardAutoTranslate ? "ON" : "OFF"}
                    </span>
                  </button>
                </div>

                {/* Sub-Tab Content: OCR Settings */}
                {coreSubTab === "ocr" && (
                  <div className="rounded-xl border border-sky-500/30 bg-sky-500/[0.04] dark:bg-sky-500/[0.06] p-4 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-ink dark:text-ink-dark flex items-center gap-1.5">
                            <Pin size={15} className="text-sky-600 dark:text-sky-400" />
                            ปักหมุดกรอบ OCR อัตโนมัติบนหน้าจอเกม (Auto-OCR)
                          </h3>
                          <span className="inline-flex items-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 px-2 py-0.5 text-[10px] font-medium">
                            dHash + Windows OCR 0 Token
                          </span>
                          {ocrWatch && (
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                                ocrWatch.running
                                  ? "bg-sky-500/15 text-sky-700 dark:text-sky-200 border-sky-500/30"
                                  : "bg-ink/5 dark:bg-white/5 text-ink-soft dark:text-ink-dark/60 border-line dark:border-line-dark"
                              }`}
                            >
                              {ocrWatch.status === "ocr"
                                ? "กำลังอ่าน OCR..."
                                : ocrWatch.status === "settling"
                                  ? "รอข้อความเกมพิมพ์จบ..."
                                  : ocrWatch.running
                                    ? "กำลังเฝ้าดูภาพเปลี่ยน"
                                    : "หยุดพักอยู่"}
                              {ocrWatch.lastOcrMs !== null && ocrWatch.lastEngine
                                ? ` · ${
                                    ocrWatch.lastEngine === "windows"
                                      ? "WinOCR"
                                      : ocrWatch.lastEngine === "local-ocr"
                                        ? "LocalOCR"
                                        : "Gemini"
                                  } ${ocrWatch.lastOcrMs}ms`
                                : ""}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-ink-soft dark:text-ink-dark/65 mt-1">
                          วางกรอบทับกล่องข้อความในเกม (ลากย้าย/ย่อขยายได้ สูงสุด 4 กรอบ) ระบบจะอ่านเฉพาะตอนข้อความเปลี่ยนและพิมพ์จบแล้ว
                        </p>
                      </div>

                      {isElectron && (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void window.electronAPI?.selectScreenOcrRegion?.()}
                            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 px-3.5 py-1.5 text-xs font-medium text-white shadow-sm"
                          >
                            <Pin size={13} />
                            ลากคลุมกรอบ OCR
                          </button>
                          <button
                            type="button"
                            disabled={(ocrWatch?.regions.length ?? 0) >= 4}
                            onClick={() => void window.electronAPI?.addScreenOcrRegion?.()}
                            title="เพิ่มกรอบ OCR เสริม (สูงสุด 4 กรอบ เช่น แยกชื่อตัวละครกับบทพูด)"
                            className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-paper dark:bg-paper-dark px-2.5 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-500/10 disabled:opacity-45"
                          >
                            <Plus size={13} />
                            เพิ่มกรอบ
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleOcrWatch()}
                            className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white shadow-sm ${
                              ocrWatch?.running
                                ? "bg-amber-600 hover:bg-amber-700"
                                : "bg-emerald-600 hover:bg-emerald-700"
                            }`}
                          >
                            {ocrWatch?.running ? <Pause size={13} /> : <Play size={13} />}
                            {ocrWatch?.running ? "หยุด Auto-OCR" : "เริ่ม Auto-OCR"}
                          </button>
                          <button
                            type="button"
                            disabled={scanningNow || (ocrWatch?.regions.length ?? 0) === 0}
                            onClick={() => void handleScanOcrNow()}
                            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-3 py-1.5 text-xs font-medium text-ink dark:text-ink-dark hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-45"
                          >
                            {scanningNow ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : (
                              <Camera size={13} />
                            )}
                            สแกนทันที
                          </button>
                          {(ocrWatch?.regions.length ?? 0) > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                void window.electronAPI?.setScreenOcrFramesVisible?.(
                                  !ocrWatch?.framesVisible
                                )
                              }
                              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-3 py-1.5 text-xs text-ink-soft dark:text-ink-dark/75 hover:text-ink dark:hover:text-ink-dark"
                            >
                              {ocrWatch?.framesVisible ? <EyeOff size={13} /> : <Eye size={13} />}
                              {ocrWatch?.framesVisible ? "ซ่อนเส้นกรอบ" : "แสดงกรอบ"}
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {!isElectron ? (
                      <p className="text-xs text-ink-soft dark:text-ink-dark/60 rounded-lg border border-line/70 dark:border-line-dark/70 bg-paper/70 dark:bg-paper-dark/60 px-3 py-2">
                        โหมดปักหมุดกรอบ Auto-OCR บนหน้าจอเกมทำงานบน{" "}
                        <strong>Kotoba Desktop (Windows)</strong> โดยใช้ Windows WinRT OCR แบบ 0
                        Token
                      </p>
                    ) : (
                      <>
                        {ocrWatch?.error && (
                          <div className="rounded-lg border border-vermilion/30 bg-vermilion/10 px-3 py-2 text-xs text-vermilion">
                            {ocrWatch.error}
                          </div>
                        )}

                        {ocrWatch && ocrWatch.regions.length > 0 && (
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
                            {ocrWatch.regions.map((reg) => (
                              <div
                                key={reg.id}
                                className="flex items-center justify-between gap-2 rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-3 py-2 text-xs"
                              >
                                <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={reg.enabled}
                                    onChange={(e) =>
                                      void window.electronAPI?.toggleScreenOcrRegion?.(
                                        reg.id,
                                        e.target.checked
                                      )
                                    }
                                    className="accent-sky-600"
                                  />
                                  <div className="min-w-0">
                                    <p className="font-medium text-ink dark:text-ink-dark truncate">
                                      {reg.label}
                                    </p>
                                    <p className="font-mono text-[10px] text-ink-soft dark:text-ink-dark/55">
                                      ({reg.bounds.x}, {reg.bounds.y}) · {reg.bounds.width}×
                                      {reg.bounds.height}px
                                    </p>
                                  </div>
                                </label>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void window.electronAPI?.removeScreenOcrRegion?.(reg.id)
                                  }
                                  aria-label={`ลบ ${reg.label}`}
                                  className="p-1 rounded text-ink-soft hover:text-vermilion shrink-0"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {ocrWatch && (
                          <div className="space-y-3 pt-2 border-t border-sky-500/20 text-xs">
                            <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
                              <div className="space-y-1">
                                <span className="text-ink dark:text-ink-dark font-medium">
                                  เครื่องมือ OCR
                                </span>
                                <div className="grid grid-cols-4 gap-1">
                                  {(
                                    [
                                      { id: "windows", label: "WinOCR" },
                                      { id: "auto", label: "Auto" },
                                      { id: "local-ocr", label: "MangaOCR" },
                                      { id: "gemini", label: "Gemini" },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() =>
                                        void window.electronAPI?.updateScreenOcrWatchConfig?.({
                                          ocrMode: opt.id,
                                        })
                                      }
                                      className={`kotoba-btn focus-ring rounded border px-1 py-1 text-[10px] font-medium ${
                                        ocrWatch.ocrMode === opt.id
                                          ? "bg-sky-600 border-sky-600 text-white"
                                          : "border-line dark:border-line-dark bg-paper dark:bg-paper-dark text-ink-soft dark:text-ink-dark/70"
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <label className="block space-y-1">
                                <div className="flex justify-between">
                                  <span className="text-ink dark:text-ink-dark">
                                    ความถี่ตรวจจับภาพเปลี่ยน
                                  </span>
                                  <span className="font-mono text-ink-soft dark:text-ink-dark/60">
                                    {ocrWatch.intervalMs}ms
                                  </span>
                                </div>
                                <input
                                  type="range"
                                  min={150}
                                  max={1200}
                                  step={50}
                                  value={ocrWatch.intervalMs}
                                  onChange={(e) =>
                                    void window.electronAPI?.updateScreenOcrWatchConfig?.({
                                      intervalMs: Number(e.target.value),
                                    })
                                  }
                                  className="w-full accent-sky-600"
                                />
                              </label>

                              <label className="block space-y-1">
                                <div className="flex justify-between">
                                  <span className="text-ink dark:text-ink-dark">
                                    รอข้อความนิ่ง (Typewriter)
                                  </span>
                                  <span className="font-mono text-ink-soft dark:text-ink-dark/60">
                                    {ocrWatch.stabilityMs}ms
                                  </span>
                                </div>
                                <input
                                  type="range"
                                  min={0}
                                  max={600}
                                  step={30}
                                  value={ocrWatch.stabilityMs}
                                  onChange={(e) =>
                                    void window.electronAPI?.updateScreenOcrWatchConfig?.({
                                      stabilityMs: Number(e.target.value),
                                    })
                                  }
                                  className="w-full accent-sky-600"
                                />
                              </label>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                              <label className="inline-flex items-center gap-2 text-ink dark:text-ink-dark cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(ocrWatch.enhanceContrast)}
                                  onChange={(e) =>
                                    void window.electronAPI?.updateScreenOcrWatchConfig?.({
                                      enhanceContrast: e.target.checked,
                                    })
                                  }
                                  className="accent-sky-600"
                                />
                                เร่งความคมชัดฟอนต์เกม (Contrast Enhance)
                              </label>

                              {ocrWatch.ocrMode === "local-ocr" && (
                                <div className="flex items-center gap-1.5 flex-1 min-w-[240px] max-w-md">
                                  <span className="text-[11px] text-ink-soft dark:text-ink-dark/65 shrink-0">
                                    Local OCR URL:
                                  </span>
                                  <input
                                    type="text"
                                    defaultValue={
                                      ocrWatch.localOcrUrl || "http://127.0.0.1:8000/ocr"
                                    }
                                    onBlur={(e) =>
                                      void window.electronAPI?.updateScreenOcrWatchConfig?.({
                                        localOcrUrl: e.target.value,
                                      })
                                    }
                                    placeholder="http://127.0.0.1:8000/ocr"
                                    className="focus-ring flex-1 rounded border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-2 py-1 font-mono text-[11px] text-ink dark:text-ink-dark"
                                  />
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* Sub-Tab Content: Game Text Hook Bridge */}
                {coreSubTab === "hook" && (
                  <HookBridgePanel
                    isElectron={isElectron}
                    extractSpeakerName={settings.extractSpeakerName}
                    onToggleExtractSpeaker={(enabled) =>
                      updateSetting("extractSpeakerName", enabled)
                    }
                    onEnsureOverlayOpen={async () => {
                      if (!overlayOpen && window.electronAPI?.openScreenOverlay) {
                        const ov = await window.electronAPI.openScreenOverlay();
                        if (ov) setOverlayOpen(ov.open);
                      }
                    }}
                    onBrowserDemoInject={(sampleText) => {
                      setTestInput(sampleText);
                      void handleManualTranslate(sampleText);
                    }}
                  />
                )}

                {/* Sub-Tab Content: Clipboard Auto-Translate */}
                {coreSubTab === "clipboard" && (
                  <div className="space-y-3">
                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.04] p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <h3 className="text-sm font-semibold text-ink dark:text-ink-dark flex items-center gap-1.5">
                          <Clipboard size={15} className="text-emerald-600 dark:text-emerald-400" />
                          ดักจับ Clipboard อัตโนมัติ (Clipboard Auto-Translate)
                        </h3>
                        <p className="text-xs text-ink-soft dark:text-ink-dark/65">
                          เมื่อก๊อปข้อความ (Ctrl+C) จากเกม, นิยายเว็บ หรือ Textractor แบบส่งเข้า
                          Clipboard ระบบจะแปลขึ้น Overlay ทันที
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          updateSetting("clipboardAutoTranslate", !settings.clipboardAutoTranslate)
                        }
                        className={`kotoba-btn focus-ring rounded-lg px-4 py-2 text-xs font-semibold text-white ${
                          settings.clipboardAutoTranslate
                            ? "bg-emerald-600 hover:bg-emerald-700"
                            : "bg-slate-600 hover:bg-slate-700"
                        }`}
                      >
                        {settings.clipboardAutoTranslate ? "กำลังเปิดดักจับ (ON)" : "ปิดอยู่ (OFF)"}
                      </button>
                    </div>
                    {quickTestInputBlock}
                  </div>
                )}
              </section>
            </>
          )}

          {/* ══════════════════════════════════════════════════════════════════
              CATEGORY 2: TRANSLATION SETTINGS (Primary / Secondary Compare / Context)
             ══════════════════════════════════════════════════════════════════ */}
          {activeCategory === "translation" && (
            <>
              <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Layers size={16} className="text-ai-600 dark:text-ai-300" />
                    <h2 className="text-sm font-semibold text-ink dark:text-ink-dark">
                      เครื่องมือแปลภาษา &amp; โหมดแปลเทียบหลายเครื่อง (Multi-Engine Compare)
                    </h2>
                  </div>
                  <span className="text-[11px] text-emerald-700 dark:text-emerald-300">
                    ใช้ Google/Bing Free เพื่อแปลฟรีไม่กินโควตา API หรือเปิดเทียบ 2 เครื่องพร้อมกัน
                  </span>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                  <div className="rounded-lg border border-line/80 dark:border-line-dark/80 p-3.5 space-y-2.5">
                    <div>
                      <p className="font-semibold text-ink dark:text-ink-dark">
                        เครื่องมือหลัก (Primary — แสดงแถวแรก)
                      </p>
                      <p className="text-[11px] text-ink-soft dark:text-ink-dark/60 mt-0.5">
                        แสดงขึ้น Overlay ก่อนเป็นบรรทัดหลัก
                      </p>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: "ai", label: "AI (ที่ตั้งไว้)" },
                          { id: "google-free", label: "Google Free" },
                          { id: "bing-free", label: "Bing Free" },
                        ] as Array<{ id: ScreenTranslatorEngine; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => updateSetting("primaryEngine", opt.id)}
                          className={`kotoba-btn focus-ring rounded-md border px-2 py-2 text-xs font-medium ${
                            settings.primaryEngine === opt.id
                              ? "bg-ai-600 border-ai-600 text-white"
                              : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70 hover:border-ai-300"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-lg border border-line/80 dark:border-line-dark/80 p-3.5 space-y-2.5">
                    <div>
                      <p className="font-semibold text-ink dark:text-ink-dark">
                        เครื่องมือเทียบคู่ (Secondary — แสดงแถวที่ 2 พร้อมกัน)
                      </p>
                      <p className="text-[11px] text-ink-soft dark:text-ink-dark/60 mt-0.5">
                        รันขนานกันเพื่อเปรียบเทียบความหมายแบบเรียลไทม์
                      </p>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(
                        [
                          { id: "none", label: "ปิด" },
                          { id: "ai", label: "AI" },
                          { id: "google-free", label: "Google" },
                          { id: "bing-free", label: "Bing" },
                        ] as Array<{ id: ScreenTranslatorSecondaryEngine; label: string }>
                      ).map((opt) => {
                        const sameAsPrimary =
                          opt.id !== "none" && opt.id === settings.primaryEngine;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={sameAsPrimary}
                            onClick={() => updateSetting("secondaryEngine", opt.id)}
                            className={`kotoba-btn focus-ring rounded-md border px-2 py-2 text-xs font-medium disabled:opacity-35 ${
                              settings.secondaryEngine === opt.id
                                ? "bg-sky-600 border-sky-600 text-white"
                                : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70 hover:border-sky-400"
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </section>

              {/* Context, AI Streaming & AI Provider Settings Shortcut */}
              <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-3 text-xs">
                <h3 className="font-semibold text-ink dark:text-ink-dark">
                  ความเร็ว Streaming, บริบทการแปล &amp; ผู้ให้บริการ AI
                </h3>
                <label className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/[0.04] px-3 py-2.5 cursor-pointer hover:bg-emerald-500/[0.08]">
                  <div>
                    <p className="font-medium text-ink dark:text-ink-dark">
                      โหมด Streaming คำแปล AI (ตัวหนังสือไหลขึ้นทีละคำ)
                    </p>
                    <p className="text-[11px] text-ink-soft dark:text-ink-dark/60">
                      แสดงคำแปลไทยบน Overlay ทันทีที่ AI สร้างคำแรกเสร็จ ไม่ต้องรอจบทั้งประโยค (รองรับ
                      Gemini / Cloud AI / Local AI)
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.streamAiTranslation}
                    onChange={(e) => updateSetting("streamAiTranslation", e.target.checked)}
                    className="accent-emerald-600 h-4 w-4"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 rounded-lg border border-line/70 dark:border-line-dark/70 px-3 py-2.5 cursor-pointer hover:bg-ai-50/40 dark:hover:bg-ai-700/10">
                  <div>
                    <p className="font-medium text-ink dark:text-ink-dark">
                      จำบริบทเกมต่อเนื่อง 3 ประโยคล่าสุด
                    </p>
                    <p className="text-[11px] text-ink-soft dark:text-ink-dark/60">
                      ช่วยให้ AI แปลสรรพนาม (ฉัน/เธอ/เขา) และอารมณ์ตัวละครต่อเนื่องสมจริงขึ้น
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.useSessionContext}
                    onChange={(e) => updateSetting("useSessionContext", e.target.checked)}
                    className="accent-ai-600 h-4 w-4"
                  />
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-ai-50/50 dark:bg-ai-700/15 border border-ai-200/70 dark:border-ai-700/50 px-3 py-2.5">
                  <span className="text-ink-soft dark:text-ink-dark/75">
                    ต้องการเปลี่ยน API Key ของ Gemini / Cloud AI (OpenAI, Claude, DeepSeek) หรือตั้งค่า
                    Local AI (Ollama / LM Studio)?
                  </span>
                  <Link
                    href="/settings"
                    className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-md bg-ai-600 hover:bg-ai-700 text-white px-3 py-1.5 text-xs font-medium shrink-0"
                  >
                    ไปหน้าตั้งค่า AI →
                  </Link>
                </div>
              </section>
            </>
          )}

          {/* ══════════════════════════════════════════════════════════════════
              CATEGORY 3: DISPLAY SETTINGS (Live Preview + Colors + Font + Align)
             ══════════════════════════════════════════════════════════════════ */}
          {activeCategory === "display" && (
            <>
              <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4">
                {liveOverlayPreviewBlock}
              </section>

              <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                {/* Original Text Style Card */}
                <div className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <h2 className="font-semibold text-ink dark:text-ink-dark">
                      ข้อความต้นฉบับ (Original Text)
                    </h2>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-ink dark:text-ink-dark">
                      <input
                        type="checkbox"
                        checked={settings.showOriginal}
                        onChange={(e) => updateSetting("showOriginal", e.target.checked)}
                        className="accent-ai-600"
                      />
                      แสดง
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <div className="flex justify-between">
                      <span className="text-ink-soft dark:text-ink-dark/75">ขนาดตัวอักษรต้นฉบับ</span>
                      <span className="font-mono text-ink dark:text-ink-dark">
                        {settings.originalFontSize}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={12}
                      max={26}
                      value={settings.originalFontSize}
                      onChange={(e) => updateSetting("originalFontSize", Number(e.target.value))}
                      className="w-full accent-ai-600"
                    />
                  </label>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-ink-soft dark:text-ink-dark/75">สีข้อความต้นฉบับ</span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="color"
                          value={settings.originalColor}
                          onChange={(e) => updateSetting("originalColor", e.target.value)}
                          className="h-6 w-8 rounded border border-line dark:border-line-dark bg-transparent cursor-pointer"
                        />
                        <span className="font-mono text-[11px] text-ink-soft dark:text-ink-dark/60">
                          {settings.originalColor}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => updateSetting("originalColor", hex)}
                          title={hex}
                          className={`h-5 w-5 rounded-full border ${
                            settings.originalColor.toUpperCase() === hex
                              ? "ring-2 ring-ai-500 border-white"
                              : "border-line dark:border-line-dark"
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2 pt-2 border-t border-line dark:border-line-dark">
                    <label className="flex items-center gap-2 cursor-pointer text-ink dark:text-ink-dark">
                      <input
                        type="checkbox"
                        checked={settings.showReading}
                        onChange={(e) => updateSetting("showReading", e.target.checked)}
                        className="accent-ai-600"
                      />
                      แสดงคำอ่าน Furigana เหนือข้อความญี่ปุ่น
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-ink dark:text-ink-dark">
                      <input
                        type="checkbox"
                        checked={settings.extractSpeakerName}
                        onChange={(e) => updateSetting("extractSpeakerName", e.target.checked)}
                        className="accent-ai-600"
                      />
                      แสดงป้ายชื่อตัวละคร (Speaker Badge)
                    </label>
                  </div>
                </div>

                {/* Translated Text & Overlay Window Style Card */}
                <div className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <h2 className="font-semibold text-ink dark:text-ink-dark">
                      คำแปลไทย &amp; หน้าต่าง Overlay (Translation)
                    </h2>
                    <button
                      type="button"
                      onClick={handleResetDisplayDefaults}
                      className="text-[11px] text-ai-600 dark:text-ai-300 hover:underline"
                    >
                      คืนค่าเริ่มต้น
                    </button>
                  </div>

                  <label className="block space-y-1">
                    <div className="flex justify-between">
                      <span className="text-ink-soft dark:text-ink-dark/75">ขนาดตัวอักษรคำแปล (ไทย)</span>
                      <span className="font-mono text-ink dark:text-ink-dark">
                        {settings.fontSize}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={14}
                      max={34}
                      value={settings.fontSize}
                      onChange={(e) => updateSetting("fontSize", Number(e.target.value))}
                      className="w-full accent-ai-600"
                    />
                  </label>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-ink-soft dark:text-ink-dark/75">สีข้อความคำแปล</span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="color"
                          value={settings.translatedColor}
                          onChange={(e) => updateSetting("translatedColor", e.target.value)}
                          className="h-6 w-8 rounded border border-line dark:border-line-dark bg-transparent cursor-pointer"
                        />
                        <span className="font-mono text-[11px] text-ink-soft dark:text-ink-dark/60">
                          {settings.translatedColor}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => updateSetting("translatedColor", hex)}
                          title={hex}
                          className={`h-5 w-5 rounded-full border ${
                            settings.translatedColor.toUpperCase() === hex
                              ? "ring-2 ring-ai-500 border-white"
                              : "border-line dark:border-line-dark"
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </div>

                  <label className="block space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-soft dark:text-ink-dark/75">ความเข้มพื้นหลัง Overlay</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => updateSetting("overlayOpacity", 0)}
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium border ${
                            settings.overlayOpacity <= 0.01
                              ? "bg-ai-600 border-ai-600 text-white"
                              : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70 hover:text-ink dark:hover:text-ink-dark"
                          }`}
                        >
                          โปร่งใส 0%
                        </button>
                        <span className="font-mono text-ink dark:text-ink-dark">
                          {Math.round(settings.overlayOpacity * 100)}%
                        </span>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={98}
                      value={Math.round(settings.overlayOpacity * 100)}
                      onChange={(e) =>
                        updateSetting("overlayOpacity", Number(e.target.value) / 100)
                      }
                      className="w-full accent-ai-600"
                    />
                  </label>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-ink-soft dark:text-ink-dark/75">การจัดวางข้อความ</span>
                    <div className="inline-flex rounded-md border border-line dark:border-line-dark overflow-hidden">
                      <button
                        type="button"
                        onClick={() => updateSetting("textAlign", "left")}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium ${
                          settings.textAlign === "left"
                            ? "bg-ai-600 text-white"
                            : "text-ink-soft dark:text-ink-dark/70"
                        }`}
                      >
                        <AlignLeft size={12} />
                        ชิดซ้าย
                      </button>
                      <button
                        type="button"
                        onClick={() => updateSetting("textAlign", "center")}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium ${
                          settings.textAlign === "center"
                            ? "bg-ai-600 text-white"
                            : "text-ink-soft dark:text-ink-dark/70"
                        }`}
                      >
                        <AlignCenter size={12} />
                        กึ่งกลาง
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2 pt-2 border-t border-line dark:border-line-dark">
                    <label className="flex items-center gap-2 cursor-pointer text-ink dark:text-ink-dark">
                      <input
                        type="checkbox"
                        checked={settings.textStroke}
                        onChange={(e) => updateSetting("textStroke", e.target.checked)}
                        className="accent-ai-600"
                      />
                      ขอบเงาตัวอักษร (อ่านชัดบนพื้นหลังเกมสว่าง)
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-ink dark:text-ink-dark">
                      <input
                        type="checkbox"
                        checked={settings.showProviderBadge}
                        onChange={(e) => updateSetting("showProviderBadge", e.target.checked)}
                        className="accent-ai-600"
                      />
                      แสดงชื่อเครื่องมือแปลและความเร็วบนแถบหัว Overlay
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-ink dark:text-ink-dark">
                      <input
                        type="checkbox"
                        checked={settings.autoHideToolbar}
                        onChange={(e) => updateSetting("autoHideToolbar", e.target.checked)}
                        className="accent-ai-600"
                      />
                      ซ่อนแถบปุ่มอัตโนมัติเมื่อเอาเมาส์ออก (Auto-Hide Toolbar)
                    </label>
                  </div>
                </div>
              </section>
            </>
          )}

          {/* ══════════════════════════════════════════════════════════════════
              CATEGORY 4: TEXT PROCESSING, GLOSSARY & PER-GAME PROFILES
             ══════════════════════════════════════════════════════════════════ */}
          {activeCategory === "processing" && (
            <>
              {/* Text Cleaning Pipeline */}
              <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-3 text-xs">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-soft dark:text-ink-dark/65">
                  การทำความสะอาดข้อความก่อนแปล (Text Pre-Processing)
                </h2>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5">
                  {(
                    [
                      ["autoCleanOcr", "ล้างขยะ OCR อัตโนมัติ (0 Token)"],
                      ["dedupeStutter", "ตัดตัวอักษรเบิ้ล / ประโยคซ้ำ"],
                      ["extractSpeakerName", "แยกชื่อตัวละครอัตโนมัติ"],
                    ] as const
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      className="flex items-center gap-2 rounded-lg border border-line/70 dark:border-line-dark/70 px-3 py-2.5 cursor-pointer hover:bg-ai-50/40 dark:hover:bg-ai-700/10"
                    >
                      <input
                        type="checkbox"
                        checked={settings[key]}
                        onChange={(e) => updateSetting(key, e.target.checked)}
                        className="accent-ai-600"
                      />
                      <span className="text-ink dark:text-ink-dark">{label}</span>
                    </label>
                  ))}
                </div>
              </section>

              {/* Per-Game Glossary & Replace Rules */}
              <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-3">
                <div>
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-soft dark:text-ink-dark/65">
                    พจนานุกรมเฉพาะเกม &amp; กฎแทนที่คำ (Glossary / Regex)
                  </h2>
                  <p className="text-[11px] text-ink-soft dark:text-ink-dark/60 mt-0.5">
                    ล็อกชื่อตัวละครหรือศัพท์เฉพาะไม่ให้แปลเพี้ยน หรือสร้างกฎ Regex ตัดแท็ก UI ออกจากบทพูด
                  </p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <div className="inline-flex rounded-md border border-line dark:border-line-dark overflow-hidden text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setRuleKind("glossary");
                        setRuleIsRegex(false);
                      }}
                      className={`px-2.5 py-1 font-medium ${
                        ruleKind === "glossary"
                          ? "bg-indigo-600 text-white"
                          : "text-ink-soft dark:text-ink-dark/70"
                      }`}
                    >
                      ชื่อ/Glossary
                    </button>
                    <button
                      type="button"
                      onClick={() => setRuleKind("filter")}
                      className={`px-2.5 py-1 font-medium ${
                        ruleKind === "filter"
                          ? "bg-ai-600 text-white"
                          : "text-ink-soft dark:text-ink-dark/70"
                      }`}
                    >
                      กรอง/Regex
                    </button>
                  </div>
                  <input
                    type="text"
                    value={ruleFind}
                    onChange={(e) => setRuleFind(e.target.value)}
                    placeholder={
                      ruleKind === "glossary"
                        ? "คำต้นฉบับ (เช่น ジョーカー)"
                        : "ข้อความ/Regex ที่ต้องการตัด"
                    }
                    className="focus-ring flex-1 min-w-[130px] rounded-md border border-line dark:border-line-dark bg-transparent px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark font-jp"
                  />
                  <input
                    type="text"
                    value={ruleReplace}
                    onChange={(e) => setRuleReplace(e.target.value)}
                    placeholder={
                      ruleKind === "glossary"
                        ? "ชื่อไทย (เช่น โจ๊กเกอร์)"
                        : "แทนที่ด้วย (เว้นว่าง = ลบทิ้ง)"
                    }
                    className="focus-ring flex-1 min-w-[130px] rounded-md border border-line dark:border-line-dark bg-transparent px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark"
                  />
                  {ruleKind === "filter" && (
                    <label className="inline-flex items-center gap-1 px-2 text-[11px] text-ink-soft dark:text-ink-dark/70 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={ruleIsRegex}
                        onChange={(e) => setRuleIsRegex(e.target.checked)}
                        className="accent-ai-600"
                      />
                      Regex
                    </label>
                  )}
                  <button
                    type="button"
                    onClick={handleAddRule}
                    disabled={!ruleFind.trim()}
                    className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-md bg-ai-600 hover:bg-ai-700 text-white px-3 py-1.5 text-xs font-medium disabled:opacity-45"
                  >
                    <Plus size={13} />
                    เพิ่ม
                  </button>
                </div>

                <div className="overflow-y-auto max-h-52 space-y-1.5 pt-1">
                  {settings.customReplaceRules.length === 0 ? (
                    <p className="text-xs text-ink-soft/70 dark:text-ink-dark/45 py-4 text-center">
                      ยังไม่มีกฎแทนที่คำ — เพิ่มชื่อตัวละครหรือคำที่อยากตัดออกได้ที่ด้านบน
                    </p>
                  ) : (
                    settings.customReplaceRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-line/70 dark:border-line-dark/70 px-2.5 py-1.5 text-xs"
                      >
                        <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={rule.enabled}
                            onChange={() => handleToggleRule(rule.id)}
                            className="accent-ai-600"
                          />
                          <span className="font-jp font-medium text-ink dark:text-ink-dark truncate">
                            {rule.find}
                          </span>
                          <span className="text-ink-soft dark:text-ink-dark/50">→</span>
                          <span className="text-ink-soft dark:text-ink-dark/80 truncate">
                            {rule.replace || "(ลบทิ้ง)"}
                          </span>
                          {rule.isRegex && (
                            <span className="text-[10px] font-mono px-1 rounded bg-ai-50 dark:bg-ai-700/30 text-ai-700 dark:text-ai-200">
                              RE
                            </span>
                          )}
                        </label>
                        <button
                          type="button"
                          onClick={() => handleDeleteRule(rule.id)}
                          aria-label="ลบกฎ"
                          className="p-1 rounded text-ink-soft hover:text-vermilion"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* Per-Game Auto-Detect Profiles (.exe) */}
              <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-xs font-semibold uppercase tracking-wide text-ink dark:text-ink-dark flex items-center gap-1.5">
                      <Gamepad2 size={15} className="text-indigo-600 dark:text-indigo-400" />
                      โปรไฟล์แยกตามเกมอัตโนมัติ (Per-Game .exe Profiles)
                    </h2>
                    <p className="text-[11px] text-ink-soft dark:text-ink-dark/60 mt-0.5">
                      บันทึกกรอบ OCR, ภาษา, เครื่องมือแปล และ Glossary แยกแต่ละเกม — เปิดเกมไหนระบบสลับให้ทันที
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-ink dark:text-ink-dark cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.autoDetectGameProfile}
                      onChange={(e) => updateSetting("autoDetectGameProfile", e.target.checked)}
                      className="accent-indigo-600"
                    />
                    ตรวจจับเกม (.exe) อัตโนมัติ
                  </label>
                </div>

                {isElectron && lastActiveWindow && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-500/30 bg-indigo-500/5 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <span className="text-ink-soft dark:text-ink-dark/65">
                        ตรวจพบหน้าต่างล่าสุด:{" "}
                      </span>
                      <span className="font-mono font-semibold text-indigo-700 dark:text-indigo-300">
                        {lastActiveWindow.processName}
                      </span>
                      {lastActiveWindow.windowTitle && (
                        <span className="text-ink-soft dark:text-ink-dark/60 ml-1.5 truncate">
                          ({lastActiveWindow.windowTitle.slice(0, 48)})
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleSaveCurrentAsGameProfile(
                          lastActiveWindow.processName,
                          lastActiveWindow.windowTitle.slice(0, 32) || lastActiveWindow.displayName
                        )
                      }
                      className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white px-2.5 py-1 text-[11px] font-medium shrink-0"
                    >
                      <Plus size={12} />
                      บันทึกค่าปัจจุบันเป็นโปรไฟล์เกมนี้
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5">
                  <input
                    type="text"
                    value={profileProcessInput}
                    onChange={(e) => setProfileProcessInput(e.target.value)}
                    placeholder="ชื่อไฟล์เกม (เช่น P5R.exe)"
                    className="focus-ring flex-1 min-w-[140px] rounded-md border border-line dark:border-line-dark bg-transparent px-2.5 py-1.5 text-xs font-mono text-ink dark:text-ink-dark"
                  />
                  <input
                    type="text"
                    value={profileNameInput}
                    onChange={(e) => setProfileNameInput(e.target.value)}
                    placeholder="ชื่อโปรไฟล์ (เช่น Persona 5 Royal)"
                    className="focus-ring flex-1 min-w-[160px] rounded-md border border-line dark:border-line-dark bg-transparent px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark"
                  />
                  <button
                    type="button"
                    disabled={!profileProcessInput.trim()}
                    onClick={() => handleSaveCurrentAsGameProfile()}
                    className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded-md bg-ai-600 hover:bg-ai-700 text-white px-3 py-1.5 text-xs font-medium disabled:opacity-45"
                  >
                    <Plus size={13} />
                    บันทึกโปรไฟล์
                  </button>
                </div>

                {profiles.length > 0 && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 pt-1">
                    {profiles.map((prof) => {
                      const isActive = settings.activeProfileId === prof.id;
                      return (
                        <div
                          key={prof.id}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                            isActive
                              ? "border-indigo-500/50 bg-indigo-500/10"
                              : "border-line dark:border-line-dark"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-medium text-ink dark:text-ink-dark truncate">
                                {prof.name}
                              </span>
                              {isActive && (
                                <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-600 text-white px-1.5 py-0.5 text-[10px]">
                                  <Check size={9} />
                                  ใช้งานอยู่
                                </span>
                              )}
                            </div>
                            <p className="font-mono text-[10px] text-ink-soft dark:text-ink-dark/60 truncate">
                              {prof.processName} · {prof.regions.length} กรอบ ·{" "}
                              {prof.customReplaceRules.length} กฎ
                            </p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleApplyGameProfile(prof)}
                              className="kotoba-btn focus-ring rounded border border-line dark:border-line-dark px-2 py-1 text-[11px] text-ink dark:text-ink-dark hover:bg-ai-50 dark:hover:bg-ai-700/20"
                            >
                              โหลด
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteGameProfile(prof.id)}
                              aria-label={`ลบโปรไฟล์ ${prof.name}`}
                              className="p-1 rounded text-ink-soft hover:text-vermilion"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}

          {/* ══════════════════════════════════════════════════════════════════
              CATEGORY 5: TTS & ANKICONNECT
             ══════════════════════════════════════════════════════════════════ */}
          {activeCategory === "tts-anki" && <AnkiTtsPanels />}

          {/* ══════════════════════════════════════════════════════════════════
              CATEGORY 6: HISTORY, UNKNOWN VOCAB PROMPT & DEDICATED CACHE
             ══════════════════════════════════════════════════════════════════ */}
          {activeCategory === "history" && (
            <>
              {quickTestInputBlock}

              <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4">
                {liveOverlayPreviewBlock}
              </section>

              <HistoryVocabPanel
                history={history}
                selectedIndex={selectedIndex}
                translating={translating}
                onSelectIndex={setSelectedIndex}
                onClearHistory={() => {
                  clearScreenTranslatorHistory();
                  setHistory([]);
                  setSelectedIndex(0);
                }}
                onDeleteEntry={(entryId) => {
                  const nextList = deleteScreenTranslatorHistoryEntry(entryId);
                  setHistory(nextList);
                  setSelectedIndex((i) =>
                    Math.max(0, Math.min(i, Math.max(0, nextList.length - 1)))
                  );
                }}
                onReloadEntry={(target) =>
                  void handleManualTranslate(target.rawText || target.cleanedText, {
                    bypassCache: true,
                  })
                }
                onError={setError}
              />
            </>
          )}
        </main>
      </div>
    </div>
  );
}
