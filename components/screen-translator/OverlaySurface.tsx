"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  BookmarkCheck,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Crop,
  Database,
  Eraser,
  Eye,
  EyeOff,
  GripHorizontal,
  Layers,
  Loader2,
  Lock,
  Pause,
  Play,
  RefreshCw,
  Settings,
  Trash2,
  Unlock,
  User,
  Volume2,
  X,
} from "lucide-react";
import {
  subscribeScreenTranslatorMessages,
  type ScreenTranslatorEntry,
  type ScreenTranslatorSettings,
  type ScreenTranslatorStreamPreview,
} from "@/lib/screen-translator";
import {
  buildScreenTranslatorVocabTokens,
  listScreenTranslatorVocabAsync,
} from "@/lib/screen-translator-cache";
import {
  scanJapaneseSentenceAsync,
  ensureStarterSeeded,
  getDictionaryEnabled,
} from "@/lib/dictionary-db";
import type { SentenceTokenMatch } from "@/lib/jp-sentence-scanner";
import { addFlashcard, saveSavedText, saveVocabulary } from "@/lib/storage";
import { generateId } from "@/lib/id";
import type { FlashcardEntry } from "@/lib/types";
import { getJlptBadgeClasses } from "@/components/GrammarReferenceModal";
import { speakWithConfiguredTts } from "@/lib/tts-engine";
import { exportCardToAnkiWithMedia } from "@/lib/anki-connect";

interface OverlaySurfaceProps {
  settings: ScreenTranslatorSettings;
  entry: ScreenTranslatorEntry | null;
  streamingPreview?: ScreenTranslatorStreamPreview | null;
  historyIndex: number;
  historyTotal: number;
  translating?: boolean;
  pendingText?: string | null;
  error?: string | null;
  isStandaloneWindow?: boolean;
  ocrWatchRunning?: boolean;
  ocrWatchStatus?: "idle" | "watching" | "settling" | "ocr" | "error";
  hasPinnedRegions?: boolean;
  framesVisible?: boolean;
  onReloadEntry?: (entry: ScreenTranslatorEntry) => void;
  onPinOcrRegion?: () => void;
  onToggleFramesVisible?: () => void;
  onScanOcrNow?: () => void;
  onToggleOcrWatch?: () => void;
  onPrevHistory?: () => void;
  onNextHistory?: () => void;
  onDeleteHistoryEntry?: (entryId: string) => void;
  onClearAllHistory?: () => void;
  onTogglePause?: () => void;
  onToggleClickThrough?: () => void;
  onOpenDashboard?: () => void;
  onClose?: () => void;
}

interface TextSegment {
  text: string;
  token?: SentenceTokenMatch;
}

function buildInteractiveSegments(
  text: string,
  tokens: readonly SentenceTokenMatch[]
): TextSegment[] {
  if (!text || tokens.length === 0) return [{ text }];
  const sorted = [...tokens]
    .filter((t) => t.start >= 0 && t.end > t.start && t.end <= text.length)
    .sort((a, b) => a.start - b.start);

  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const tok of sorted) {
    if (tok.start < cursor) continue;
    if (tok.start > cursor) {
      segments.push({ text: text.slice(cursor, tok.start) });
    }
    segments.push({ text: text.slice(tok.start, tok.end), token: tok });
    cursor = tok.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor) });
  }
  return segments;
}

function speakText(text: string, lang: "Japanese" | "English"): void {
  void speakWithConfiguredTts(text, lang);
}

export default function OverlaySurface({
  settings,
  entry,
  streamingPreview = null,
  historyIndex,
  historyTotal,
  translating = false,
  pendingText = null,
  error = null,
  isStandaloneWindow = false,
  ocrWatchRunning = false,
  ocrWatchStatus = "idle",
  hasPinnedRegions = false,
  framesVisible = false,
  onReloadEntry,
  onPinOcrRegion,
  onToggleFramesVisible,
  onScanOcrNow,
  onToggleOcrWatch,
  onPrevHistory,
  onNextHistory,
  onDeleteHistoryEntry,
  onClearAllHistory,
  onTogglePause,
  onToggleClickThrough,
  onOpenDashboard,
  onClose,
}: OverlaySurfaceProps) {
  const [tokens, setTokens] = useState<SentenceTokenMatch[]>([]);
  const [activeToken, setActiveToken] = useState<SentenceTokenMatch | null>(null);
  const [addedWordKeys, setAddedWordKeys] = useState<Record<string, boolean>>({});
  const [savedWordKeys, setSavedWordKeys] = useState<Record<string, boolean>>({});
  const [savedEntryIds, setSavedEntryIds] = useState<Record<string, boolean>>({});
  const [cacheVersion, setCacheVersion] = useState(0);
  const [dupNoticeKey, setDupNoticeKey] = useState<string | null>(null);
  const [ankiBusy, setAnkiBusy] = useState(false);
  const [ankiFeedback, setAnkiFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const scanReqRef = useRef(0);
  const clearConfirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (clearConfirmTimerRef.current !== null) {
        window.clearTimeout(clearConfirmTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setConfirmClearAll(false);
  }, [historyTotal]);

  function handleClearAllClick() {
    if (!onClearAllHistory) return;
    if (!confirmClearAll) {
      setConfirmClearAll(true);
      if (clearConfirmTimerRef.current !== null) {
        window.clearTimeout(clearConfirmTimerRef.current);
      }
      clearConfirmTimerRef.current = window.setTimeout(() => {
        setConfirmClearAll(false);
        clearConfirmTimerRef.current = null;
      }, 3500);
      return;
    }
    if (clearConfirmTimerRef.current !== null) {
      window.clearTimeout(clearConfirmTimerRef.current);
      clearConfirmTimerRef.current = null;
    }
    setConfirmClearAll(false);
    onClearAllHistory();
  }

  useEffect(() => {
    if (getDictionaryEnabled()) {
      void ensureStarterSeeded().catch(() => {});
    }
    const unsub = subscribeScreenTranslatorMessages((msg) => {
      if (msg.type === "cache-updated") {
        setCacheVersion((v) => v + 1);
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    const reqId = ++scanReqRef.current;
    setActiveToken(null);
    setDupNoticeKey(null);
    setAnkiFeedback(null);
    if (!entry || !entry.cleanedText.trim()) {
      setTokens([]);
      return;
    }
    void Promise.all([
      entry.sourceLanguage === "Japanese"
        ? scanJapaneseSentenceAsync(entry.cleanedText)
        : Promise.resolve(null),
      listScreenTranslatorVocabAsync(),
    ]).then(([res, savedVocab]) => {
      if (reqId !== scanReqRef.current) return;
      const baseTokens = res?.words ?? [];
      setTokens(buildScreenTranslatorVocabTokens(entry.cleanedText, savedVocab, baseTokens));
    });
  }, [entry, cacheVersion]);

  function handleSaveCurrentEntryToSavedText() {
    if (!entry) return;
    saveSavedText({
      id: generateId("saved"),
      sourceLanguage: entry.sourceLanguage,
      originalText: entry.cleanedText,
      reading: entry.reading ?? null,
      translatedSummary: entry.translatedText,
      createdAt: new Date().toISOString(),
      result: {
        sourceLanguage: entry.sourceLanguage,
        word: entry.cleanedText,
        reading: entry.reading ?? null,
        meaning: [entry.translatedText],
        explanation: entry.speaker
          ? `ตัวละคร: ${entry.speaker} · จาก ScreenTranslator`
          : "จาก ScreenTranslator",
        examples: [],
        relatedWords: [],
      },
    });
    setSavedEntryIds((prev) => ({ ...prev, [entry.id]: true }));
  }

  function handleSaveTokenToSavedText(tok: SentenceTokenMatch) {
    const key = tok.matchedTerm + "\u001F" + (tok.matchedReading ?? "");
    const now = new Date().toISOString();
    const meanings =
      tok.meanings.length > 0
        ? tok.meanings
        : tok.englishGloss && tok.englishGloss.length > 0
          ? tok.englishGloss.map((g) => `[EN] ${g}`)
          : [tok.matchedTerm];
    const summary = meanings.join(" · ");
    const explanation = tok.deinflectionLabel
      ? `รูปในเกม: ${tok.surface} (${tok.deinflectionLabel}) · จาก ScreenTranslator`
      : `จาก ScreenTranslator (${tok.packName})`;

    saveSavedText({
      id: generateId("saved"),
      sourceLanguage: "Japanese",
      originalText: tok.matchedTerm,
      reading: tok.matchedReading ?? null,
      translatedSummary: summary,
      createdAt: now,
      savedFrom: "dictionary",
      result: {
        sourceLanguage: "Japanese",
        word: tok.matchedTerm,
        reading: tok.matchedReading ?? null,
        partOfSpeech: tok.partOfSpeech ?? null,
        meaning: meanings,
        explanation,
        usageNote: tok.jlptLevel ? `JLPT ${tok.jlptLevel}` : null,
        examples: entry
          ? [
              {
                original: entry.cleanedText,
                reading: entry.reading ?? "",
                translation: entry.translatedText,
              },
            ]
          : [],
        relatedWords: [],
      },
    });
    setSavedWordKeys((prev) => ({ ...prev, [key]: true }));
  }

  const segments = useMemo(
    () => (entry ? buildInteractiveSegments(entry.cleanedText, tokens) : []),
    [entry, tokens]
  );

  const textShadowStyle = settings.textStroke
    ? "-1.5px -1.5px 0 rgba(0,0,0,0.95), 1.5px -1.5px 0 rgba(0,0,0,0.95), -1.5px 1.5px 0 rgba(0,0,0,0.95), 1.5px 1.5px 0 rgba(0,0,0,0.95), 0 0 6px rgba(0,0,0,0.9)"
    : "none";

  function handleSaveTokenFlashcard(tok: SentenceTokenMatch, allowDuplicate = false) {
    const key = tok.matchedTerm + "\u001F" + (tok.matchedReading ?? "");
    const now = new Date().toISOString();
    const meanings =
      tok.meanings.length > 0
        ? tok.meanings
        : tok.englishGloss && tok.englishGloss.length > 0
          ? tok.englishGloss.map((g) => `[EN] ${g}`)
          : [tok.matchedTerm];
    const explanation = tok.deinflectionLabel
      ? `รูปในเกม: ${tok.surface} (${tok.deinflectionLabel}) · จาก ScreenTranslator`
      : `จาก ScreenTranslator (${tok.packName})`;

    const vocab = saveVocabulary({
      id: generateId("voc"),
      sourceLanguage: "Japanese",
      word: tok.matchedTerm,
      reading: tok.matchedReading,
      partOfSpeech: tok.partOfSpeech,
      meaning: meanings,
      explanation,
      usageNote: tok.jlptLevel ? `JLPT ${tok.jlptLevel}` : null,
      examples: entry
        ? [
            {
              original: entry.cleanedText,
              reading: entry.reading ?? "",
              translation: entry.translatedText,
            },
          ]
        : [],
      relatedWords: [],
      createdAt: now,
    });

    const card: FlashcardEntry = {
      id: generateId("fc"),
      vocabularyId: vocab.id,
      word: tok.matchedTerm,
      reading: tok.matchedReading,
      meaning: meanings,
      explanation,
      examples: entry
        ? [
            {
              original: entry.cleanedText,
              reading: entry.reading ?? "",
              translation: entry.translatedText,
            },
          ]
        : [],
      language: "Japanese",
      createdAt: now,
      reviewStatus: "new",
    };

    const res = addFlashcard(card, { allowDuplicate });
    if (res.duplicate && !allowDuplicate) {
      setDupNoticeKey(key);
      return;
    }
    setDupNoticeKey(null);
    setAddedWordKeys((prev) => ({ ...prev, [key]: true }));
  }

  async function handleExportTokenToAnki(tok: SentenceTokenMatch) {
    if (ankiBusy) return;
    setAnkiBusy(true);
    setAnkiFeedback(null);
    try {
      const meaning =
        tok.meanings.length > 0
          ? tok.meanings.join(" · ")
          : tok.englishGloss?.join(" · ") || tok.matchedTerm;
      const res = await exportCardToAnkiWithMedia({
        word: tok.matchedTerm,
        reading: tok.matchedReading,
        meaning,
        sentence: entry?.cleanedText,
        sentenceTranslation: entry?.translatedText,
        language: "Japanese",
      });
      if (res.ok) {
        const extras: string[] = [];
        if (res.attachedPicture) extras.push("ภาพ");
        if (res.attachedAudio) extras.push("เสียง");
        setAnkiFeedback({
          ok: true,
          msg: `ส่งเข้า Anki แล้ว${extras.length > 0 ? ` (+${extras.join("+")})` : ""}`,
        });
      } else {
        setAnkiFeedback({ ok: false, msg: res.error || "ส่งเข้า Anki ไม่สำเร็จ" });
      }
    } finally {
      setAnkiBusy(false);
    }
  }

  const activeKey = activeToken
    ? activeToken.matchedTerm + "\u001F" + (activeToken.matchedReading ?? "")
    : null;

  const hasActiveContent = Boolean(entry || streamingPreview || translating || error || activeToken);
  const showToolbar =
    !isStandaloneWindow ||
    !settings.autoHideToolbar ||
    isHovered ||
    confirmClearAll ||
    !hasActiveContent;
  const isPureTransparent = settings.overlayOpacity <= 0.01;
  const showGlassShell = !isPureTransparent || isHovered || !hasActiveContent || !isStandaloneWindow;

  return (
    <div
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={`group relative flex flex-col justify-between text-white select-text border overflow-hidden transition-all duration-150 ${
        isStandaloneWindow ? "h-screen w-screen rounded-xl" : "rounded-xl min-h-[168px]"
      }`}
      style={{
        backgroundColor: showGlassShell
          ? isPureTransparent
            ? "rgba(12, 16, 26, 0.14)"
            : `rgba(12, 16, 26, ${settings.overlayOpacity})`
          : "transparent",
        borderColor: showGlassShell
          ? isPureTransparent
            ? "rgba(255, 255, 255, 0.16)"
            : "rgba(255, 255, 255, 0.15)"
          : "transparent",
        backdropFilter: !isPureTransparent ? "blur(8px)" : "none",
      }}
    >
      {/* Top Drag Handle & Compact Auto-Hide Icon Toolbar */}
      <div
        className={`flex items-center justify-between gap-2 px-2.5 py-1 text-[11px] text-white/85 shrink-0 transition-opacity duration-150 ${
          isPureTransparent && isStandaloneWindow
            ? "mx-1.5 mt-1 rounded-lg border border-white/15 bg-slate-950/75 backdrop-blur-md"
            : "border-b border-white/10 bg-black/25"
        } ${showToolbar ? "opacity-100" : "opacity-0 pointer-events-none"}`}
        style={
          isStandaloneWindow
            ? ({ WebkitAppRegion: "drag" } as React.CSSProperties)
            : undefined
        }
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {isStandaloneWindow && (
            <GripHorizontal size={13} className="text-white/50 shrink-0" />
          )}
          <span
            className={`inline-block h-2 w-2 rounded-full shrink-0 ${
              translating || ocrWatchStatus === "ocr"
                ? "bg-amber-400 animate-pulse"
                : ocrWatchRunning || settings.clipboardAutoTranslate
                  ? "bg-emerald-400"
                  : "bg-slate-400"
            }`}
          />
          {!isStandaloneWindow && (
            <span className="font-medium tracking-wide truncate">
              Kotoba ScreenTranslator
            </span>
          )}
          {entry?.profileName && (
            <span className="hidden sm:inline-flex items-center rounded-full bg-indigo-500/25 border border-indigo-400/35 px-2 py-0.5 text-[10px] text-indigo-200 shrink-0">
              {entry.profileName}
            </span>
          )}
          {ocrWatchRunning && !translating && (
            <span className="inline-flex items-center rounded-full bg-sky-500/25 border border-sky-400/35 px-1.5 py-0.5 text-[10px] text-sky-200 shrink-0">
              {ocrWatchStatus === "ocr"
                ? "OCR..."
                : ocrWatchStatus === "settling"
                  ? "รอข้อความ..."
                  : "Auto"}
            </span>
          )}
          {entry && !translating && settings.showProviderBadge && (
            <span className="hidden sm:inline-flex items-center rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-emerald-300 shrink-0">
              {entry.providerLabel} · {entry.latencyMs}ms
            </span>
          )}
          {translating && (
            <span className="inline-flex items-center gap-1 text-[10px] text-amber-300">
              <Loader2 size={10} className="animate-spin" />
              กำลังแปล...
            </span>
          )}
        </div>

        {/* Non-draggable interactive toolbar buttons */}
        <div
          className="flex items-center gap-1 shrink-0"
          style={
            isStandaloneWindow
              ? ({ WebkitAppRegion: "no-drag" } as React.CSSProperties)
              : undefined
          }
        >
          {historyTotal > 0 && (
            <div className="inline-flex items-center gap-0.5 mr-0.5">
              {historyTotal > 1 && (
                <>
                  <button
                    type="button"
                    onClick={onPrevHistory}
                    disabled={historyIndex >= historyTotal - 1}
                    title="ย้อนดูประโยคก่อนหน้า"
                    className="p-1 rounded hover:bg-white/15 disabled:opacity-30"
                  >
                    <ChevronLeft size={13} />
                  </button>
                  <span className="text-[10px] text-white/60 tabular-nums px-0.5">
                    {historyIndex + 1}/{historyTotal}
                  </span>
                  <button
                    type="button"
                    onClick={onNextHistory}
                    disabled={historyIndex <= 0}
                    title="ประโยคถัดไป"
                    className="p-1 rounded hover:bg-white/15 disabled:opacity-30"
                  >
                    <ChevronRight size={13} />
                  </button>
                </>
              )}

              {entry && onDeleteHistoryEntry && (
                <button
                  type="button"
                  onClick={() => onDeleteHistoryEntry(entry.id)}
                  title="ลบประวัติเฉพาะรายการนี้"
                  className="p-1 rounded hover:bg-rose-500/30 text-white/70 hover:text-rose-200"
                >
                  <Trash2 size={12} />
                </button>
              )}

              {onClearAllHistory && (
                <button
                  type="button"
                  onClick={handleClearAllClick}
                  title={
                    confirmClearAll
                      ? "คลิกอีกครั้งเพื่อยืนยันล้างประวัติทั้งหมด"
                      : "ล้างประวัติทั้งหมด"
                  }
                  className={`inline-flex items-center gap-1 rounded px-1 py-0.5 text-[10px] transition-colors ${
                    confirmClearAll
                      ? "bg-rose-500/80 text-white font-semibold px-1.5"
                      : "p-1 text-white/70 hover:text-rose-200 hover:bg-rose-500/30"
                  }`}
                >
                  <Eraser size={12} />
                  {confirmClearAll && <span>ล้างหมด?</span>}
                </button>
              )}
            </div>
          )}

          {entry && onReloadEntry && (
            <button
              type="button"
              disabled={translating}
              onClick={() => onReloadEntry(entry)}
              title="แปลประโยคนี้ใหม่อีกครั้ง (ข้ามแคช)"
              className="p-1 rounded hover:bg-white/15 text-sky-300 hover:text-white disabled:opacity-40"
            >
              <RefreshCw size={13} className={translating ? "animate-spin" : ""} />
            </button>
          )}

          {entry && (
            <button
              type="button"
              onClick={handleSaveCurrentEntryToSavedText}
              title={
                savedEntryIds[entry.id]
                  ? "บันทึกทั้งประโยคนี้เข้าหน้า Saved Text แล้ว"
                  : "บันทึกทั้งประโยคนี้เข้าหน้า Saved Text"
              }
              className={`p-1 rounded hover:bg-white/15 ${
                savedEntryIds[entry.id]
                  ? "text-emerald-300"
                  : "text-white/80 hover:text-white"
              }`}
            >
              {savedEntryIds[entry.id] ? <BookmarkCheck size={13} /> : <Bookmark size={13} />}
            </button>
          )}

          {entry && (
            <button
              type="button"
              onClick={() => speakText(entry.cleanedText, entry.sourceLanguage)}
              title="อ่านออกเสียงต้นฉบับ (TTS)"
              className="p-1 rounded hover:bg-white/15 text-white/80 hover:text-white"
            >
              <Volume2 size={13} />
            </button>
          )}

          {(onPinOcrRegion || onToggleOcrWatch) && (
            <span className="h-3 w-px bg-white/15 mx-0.5" aria-hidden="true" />
          )}

          {onPinOcrRegion && (
            <button
              type="button"
              onClick={onPinOcrRegion}
              title="ลากคลุมกรอบ OCR ใหม่บนหน้าจอ (เริ่มแปลอัตโนมัติ)"
              className={`p-1 rounded hover:bg-white/15 ${
                hasPinnedRegions ? "text-sky-300 hover:text-white" : "text-white/85 hover:text-white"
              }`}
            >
              <Crop size={13} />
            </button>
          )}

          {hasPinnedRegions && onToggleFramesVisible && (
            <button
              type="button"
              onClick={onToggleFramesVisible}
              title={framesVisible ? "ซ่อนเส้นกรอบ OCR" : "แสดงเส้นกรอบ OCR"}
              className={`p-1 rounded hover:bg-white/15 ${
                framesVisible ? "text-sky-300 hover:text-white" : "text-white/60 hover:text-white"
              }`}
            >
              {framesVisible ? <Eye size={13} /> : <EyeOff size={13} />}
            </button>
          )}

          {hasPinnedRegions && onScanOcrNow && (
            <button
              type="button"
              onClick={onScanOcrNow}
              title="สแกนกรอบ OCR ที่ปักหมุดไว้ทันที"
              className="p-1 rounded hover:bg-white/15 text-sky-300 hover:text-white"
            >
              <Camera size={13} />
            </button>
          )}

          {onToggleOcrWatch ? (
            <button
              type="button"
              onClick={onToggleOcrWatch}
              title={ocrWatchRunning ? "หยุด Auto-OCR ชั่วคราว" : "เริ่ม Auto-OCR อัตโนมัติ"}
              className={`p-1 rounded hover:bg-white/15 ${
                ocrWatchRunning ? "text-amber-300 hover:text-amber-200" : "text-emerald-300 hover:text-emerald-200"
              }`}
            >
              {ocrWatchRunning ? <Pause size={13} /> : <Play size={13} />}
            </button>
          ) : onTogglePause ? (
            <button
              type="button"
              onClick={onTogglePause}
              title={
                settings.clipboardAutoTranslate
                  ? "หยุดดักจับ Clipboard ชั่วคราว"
                  : "เปิดดักจับ Clipboard อัตโนมัติ"
              }
              className={`p-1 rounded hover:bg-white/15 ${
                settings.clipboardAutoTranslate ? "text-emerald-300" : "text-amber-300"
              }`}
            >
              {settings.clipboardAutoTranslate ? <Pause size={13} /> : <Play size={13} />}
            </button>
          ) : null}

          {onToggleClickThrough && (
            <button
              type="button"
              onClick={onToggleClickThrough}
              title={
                settings.clickThrough
                  ? "ปลดล็อก Overlay"
                  : "ล็อกคลิกทะลุไปเล่นเกม (ปลดล็อกได้จาก Tray หรือ Dashboard)"
              }
              className={`p-1 rounded hover:bg-white/15 ${
                settings.clickThrough ? "text-amber-300" : "text-white/80 hover:text-white"
              }`}
            >
              {settings.clickThrough ? <Lock size={13} /> : <Unlock size={13} />}
            </button>
          )}

          {onOpenDashboard && (
            <button
              type="button"
              onClick={onOpenDashboard}
              title="เปิดตั้งค่า ScreenTranslator"
              className="p-1 rounded hover:bg-white/15 text-white/80 hover:text-white"
            >
              <Settings size={13} />
            </button>
          )}

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="ปิด Overlay"
              className="p-1 rounded hover:bg-rose-500/40 text-white/80 hover:text-white"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Main Subtitle Content Area */}
      <div
        className={`flex-1 overflow-y-auto px-4 py-3 space-y-2 ${
          settings.textAlign === "center" ? "text-center" : "text-left"
        }`}
      >
        {error && (
          <div className="rounded-md bg-rose-500/25 border border-rose-400/40 px-2.5 py-1.5 text-xs text-rose-100">
            {error}
          </div>
        )}

        {streamingPreview ? (
          <div className="space-y-1.5">
            {streamingPreview.speaker && (
              <div
                className={`flex items-center gap-1.5 ${
                  settings.textAlign === "center" ? "justify-center" : "justify-start"
                }`}
              >
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-amber-400/20 border border-amber-300/45 px-2.5 py-0.5 text-xs font-semibold text-amber-200 tracking-wide shadow-sm"
                  style={{ textShadow: textShadowStyle }}
                >
                  <User size={11} className="shrink-0 text-amber-300" />
                  <span className="font-jp">{streamingPreview.speaker}</span>
                </span>
              </div>
            )}
            {settings.showOriginal && (
              <p
                className="font-jp leading-relaxed opacity-90"
                style={{
                  fontSize: `${settings.originalFontSize}px`,
                  color: settings.originalColor || "#F8FAFC",
                  textShadow: textShadowStyle,
                }}
              >
                {streamingPreview.cleanedText}
              </p>
            )}
            <p
              className="font-medium leading-relaxed"
              style={{
                fontSize: `${settings.fontSize}px`,
                color: settings.translatedColor || "#FFFFFF",
                textShadow: textShadowStyle,
              }}
            >
              {streamingPreview.translatedText}
              <span className="inline-block w-1.5 h-[0.9em] ml-1 align-middle bg-amber-300/90 animate-pulse rounded-sm" />
            </p>
          </div>
        ) : (
          <>
            {!entry && !translating && (
              <div className="py-3 text-center space-y-1">
                <p className="text-sm text-white/90" style={{ textShadow: textShadowStyle }}>
                  กดไอคอน ลากคลุมกรอบ OCR ด้านบน เพื่อลากครอบข้อความและแปลสดทันที
                </p>
                <p className="text-[11px] text-white/65" style={{ textShadow: textShadowStyle }}>
                  หรือก๊อปข้อความญี่ปุ่น/อังกฤษ (Ctrl+C) · ชี้คำญี่ปุ่นดูความหมาย 0 Token
                </p>
              </div>
            )}

            {!entry && translating && pendingText && (
              <p
                className="font-jp text-white/80 leading-relaxed"
                style={{ fontSize: `${settings.originalFontSize}px`, textShadow: textShadowStyle }}
              >
                {pendingText}
              </p>
            )}

            {entry && (
          <>
            {/* Phase 5: Visual Novel Character Speaker Name Badge */}
            {entry.speaker && (
              <div
                className={`flex items-center gap-1.5 ${
                  settings.textAlign === "center" ? "justify-center" : "justify-start"
                }`}
              >
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-amber-400/20 border border-amber-300/45 px-2.5 py-0.5 text-xs font-semibold text-amber-200 tracking-wide shadow-sm"
                  style={{ textShadow: textShadowStyle }}
                >
                  <User size={11} className="shrink-0 text-amber-300" />
                  <span className="font-jp">{entry.speaker}</span>
                </span>
              </div>
            )}

            {/* Interactive Original Text (Yomitan 0-Token Hover/Click Words) */}
            {settings.showOriginal && (
              <div className="space-y-0.5">
                {settings.showReading && entry.reading && entry.sourceLanguage === "Japanese" && (
                  <p
                    className="font-jp text-sky-200/85 leading-snug"
                    style={{
                      fontSize: `${Math.max(11, settings.originalFontSize - 3)}px`,
                      textShadow: textShadowStyle,
                    }}
                  >
                    {entry.reading}
                  </p>
                )}
                <p
                  className="font-jp leading-relaxed"
                  style={{
                    fontSize: `${settings.originalFontSize}px`,
                    color: settings.originalColor || "#F8FAFC",
                    textShadow: textShadowStyle,
                  }}
                >
                  {segments.map((seg, idx) => {
                    if (!seg.token) {
                      return <span key={idx}>{seg.text}</span>;
                    }
                    const tok = seg.token;
                    const isActive =
                      activeToken &&
                      activeToken.start === tok.start &&
                      activeToken.end === tok.end;
                    return (
                      <span
                        key={`${tok.start}-${tok.end}-${idx}`}
                        role="button"
                        tabIndex={0}
                        onMouseEnter={() => setActiveToken(tok)}
                        onClick={() => setActiveToken(isActive ? null : tok)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setActiveToken(isActive ? null : tok);
                          }
                        }}
                        title={`${tok.matchedTerm}${tok.matchedReading ? ` (${tok.matchedReading})` : ""}: ${tok.meanings.join(" · ")}`}
                        className={`cursor-pointer rounded px-0.5 transition-colors underline decoration-dotted underline-offset-4 ${
                          isActive
                            ? "bg-sky-400/35 text-white decoration-sky-300"
                            : "decoration-white/35 hover:bg-white/15 hover:decoration-sky-300"
                        }`}
                      >
                        {seg.text}
                      </span>
                    );
                  })}
                </p>
              </div>
            )}

            {/* Yomitan 0-Token Word Mini-Popup */}
            {activeToken && (
              <div className="rounded-lg border border-sky-400/35 bg-slate-950/90 px-3 py-2 text-xs space-y-1.5 shadow-lg">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeToken.jlptLevel && (
                      <span
                        className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold border ${getJlptBadgeClasses(activeToken.jlptLevel)}`}
                      >
                        {activeToken.jlptLevel}
                      </span>
                    )}
                    <span className="font-jp text-sm font-semibold text-white">
                      {activeToken.matchedTerm}
                    </span>
                    {activeToken.matchedReading &&
                      activeToken.matchedReading !== activeToken.matchedTerm && (
                        <span className="font-jp text-sky-200/80">
                          ({activeToken.matchedReading})
                        </span>
                      )}
                    {activeToken.partOfSpeech && (
                      <span className="text-[10px] rounded-full bg-white/10 px-2 py-0.5 text-white/75">
                        {activeToken.partOfSpeech}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => speakText(activeToken.matchedReading || activeToken.matchedTerm, "Japanese")}
                      title="ฟังเสียงคำศัพท์นี้"
                      className="p-1 rounded border border-white/15 text-white/80 hover:text-white hover:bg-white/15"
                    >
                      <Volume2 size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveTokenToSavedText(activeToken)}
                      title="บันทึกเฉพาะคำศัพท์นี้เข้าหน้า Saved Text"
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium border ${
                        activeKey && savedWordKeys[activeKey]
                          ? "bg-emerald-500/20 border-emerald-400/40 text-emerald-200"
                          : "bg-amber-500/20 border-amber-400/40 text-amber-100 hover:bg-amber-500/35"
                      }`}
                    >
                      {activeKey && savedWordKeys[activeKey] ? (
                        <>
                          <BookmarkCheck size={11} />
                          Saved
                        </>
                      ) : (
                        <>
                          <Bookmark size={11} />
                          Save Text
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={ankiBusy}
                      onClick={() => void handleExportTokenToAnki(activeToken)}
                      title="ส่งคำนี้ + ประโยค + ภาพเกม + เสียงเข้า Anki (AnkiConnect)"
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium border bg-indigo-500/20 border-indigo-400/40 text-indigo-100 hover:bg-indigo-500/35 disabled:opacity-50"
                    >
                      {ankiBusy ? <Loader2 size={11} className="animate-spin" /> : <Database size={11} />}
                      Anki
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveTokenFlashcard(activeToken, false)}
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium border ${
                        activeKey && addedWordKeys[activeKey]
                          ? "bg-emerald-500/20 border-emerald-400/40 text-emerald-200"
                          : "bg-sky-500/20 border-sky-400/40 text-sky-100 hover:bg-sky-500/35"
                      }`}
                    >
                      {activeKey && addedWordKeys[activeKey] ? (
                        <>
                          <Check size={11} />
                          บันทึกแล้ว
                        </>
                      ) : (
                        <>
                          <Layers size={11} />
                          สร้าง Flashcard
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveToken(null)}
                      aria-label="ปิดหน้าต่างคำศัพท์"
                      className="p-0.5 rounded text-white/60 hover:text-white hover:bg-white/10"
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>

                {activeToken.deinflectionLabel && (
                  <p className="text-[11px] text-indigo-200">
                    「{activeToken.surface}」→ ผันจาก {activeToken.matchedTerm} ·{" "}
                    {activeToken.deinflectionLabel}
                  </p>
                )}

                <p className="text-white/95 font-medium leading-relaxed">
                  {activeToken.meanings.length > 0
                    ? activeToken.meanings.join(" · ")
                    : activeToken.englishGloss?.join(" · ") || activeToken.matchedTerm}
                </p>

                {dupNoticeKey === activeKey && (
                  <div className="flex items-center justify-between gap-2 rounded bg-amber-500/20 border border-amber-400/35 px-2 py-1 text-[11px] text-amber-100">
                    <span>มีการ์ดคำนี้อยู่แล้ว</span>
                    <button
                      type="button"
                      onClick={() => handleSaveTokenFlashcard(activeToken, true)}
                      className="rounded bg-amber-500 px-2 py-0.5 text-slate-950 font-semibold hover:bg-amber-400"
                    >
                      เพิ่มอยู่ดี
                    </button>
                  </div>
                )}
                {ankiFeedback && (
                  <div
                    className={`rounded px-2 py-1 text-[11px] border ${
                      ankiFeedback.ok
                        ? "bg-emerald-500/20 border-emerald-400/35 text-emerald-100"
                        : "bg-rose-500/20 border-rose-400/35 text-rose-100"
                    }`}
                  >
                    {ankiFeedback.msg}
                  </div>
                )}
              </div>
            )}

            {/* Main Thai Translation Subtitle (Primary Engine) */}
            <p
              className="font-medium leading-relaxed"
              style={{
                fontSize: `${settings.fontSize}px`,
                color: settings.translatedColor || "#FFFFFF",
                textShadow: textShadowStyle,
              }}
            >
              {entry.translatedText}
            </p>

            {/* Phase 3: Secondary Engine Compare Row */}
            {entry.secondary && (
              <div className="pt-1.5 mt-1 border-t border-white/15 space-y-0.5">
                <div
                  className={`flex items-center gap-1.5 text-[10px] text-sky-300/90 ${
                    settings.textAlign === "center" ? "justify-center" : "justify-start"
                  }`}
                >
                  <span className="inline-flex items-center rounded-full bg-sky-500/20 border border-sky-400/30 px-1.5 py-0.5 font-medium">
                    เทียบคู่ · {entry.secondary.providerLabel}
                    {entry.secondary.latencyMs > 0 ? ` · ${entry.secondary.latencyMs}ms` : ""}
                  </span>
                </div>
                {entry.secondary.error ? (
                  <p className="text-[11px] text-amber-200/85">{entry.secondary.error}</p>
                ) : (
                  <p
                    className="font-normal text-sky-100/95 leading-relaxed"
                    style={{
                      fontSize: `${Math.max(13, settings.fontSize - 2)}px`,
                      textShadow: textShadowStyle,
                    }}
                  >
                    {entry.secondary.translatedText}
                  </p>
                )}
              </div>
            )}
          </>
        )}
          </>
        )}
      </div>
    </div>
  );
}
