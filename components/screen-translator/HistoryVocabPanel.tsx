"use client";

import { useEffect, useState } from "react";
import {
  Bookmark,
  BookmarkCheck,
  Check,
  Database,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import {
  broadcastScreenTranslatorMessage,
  subscribeScreenTranslatorMessages,
  type ScreenTranslatorEntry,
} from "@/lib/screen-translator";
import {
  clearScreenTranslatorTranslationCacheAsync,
  clearScreenTranslatorVocabAsync,
  deleteScreenTranslatorVocabAsync,
  dismissUnknownWord,
  extractUnknownWordsFromScan,
  getDismissedUnknownWords,
  getScreenTranslatorCacheStatsAsync,
  listScreenTranslatorVocabAsync,
  saveScreenTranslatorVocabAsync,
  type ScreenTranslatorCacheStats,
  type ScreenTranslatorSavedVocab,
} from "@/lib/screen-translator-cache";
import { scanJapaneseSentenceAsync, ensureStarterSeeded, getDictionaryEnabled } from "@/lib/dictionary-db";
import { saveSavedText } from "@/lib/storage";
import { generateId } from "@/lib/id";
import { speakWithConfiguredTts } from "@/lib/tts-engine";
import { exportCardToAnkiWithMedia } from "@/lib/anki-connect";
import { getLocalAiSettings } from "@/lib/local-ai-settings";
import { getCloudAiSettings } from "@/lib/cloud-ai-settings";
import { buildTranslateRequestPayload, resolveLocalAiRouting } from "@/lib/local-ai-ui";

interface HistoryVocabPanelProps {
  history: ScreenTranslatorEntry[];
  selectedIndex: number;
  translating: boolean;
  onSelectIndex: (idx: number) => void;
  onDeleteEntry?: (entryId: string) => void;
  onClearHistory: () => void;
  onReloadEntry: (entry: ScreenTranslatorEntry) => void;
  onError: (msg: string) => void;
}

interface ActiveWordEditor {
  entryId: string;
  term: string;
  reading: string;
  meaning: string;
  sourceLanguage: "Japanese" | "English";
  contextSentence: string;
  contextTranslation: string;
  profileName: string | null;
}

export default function HistoryVocabPanel({
  history,
  selectedIndex,
  translating,
  onSelectIndex,
  onDeleteEntry,
  onClearHistory,
  onReloadEntry,
  onError,
}: HistoryVocabPanelProps) {
  const [savedEntryIds, setSavedEntryIds] = useState<Record<string, boolean>>({});
  const [unknownByEntry, setUnknownByEntry] = useState<Record<string, string[]>>({});
  const [savedVocabList, setSavedVocabList] = useState<ScreenTranslatorSavedVocab[]>([]);
  const [cacheStats, setCacheStats] = useState<ScreenTranslatorCacheStats>({
    translationCount: 0,
    vocabCount: 0,
  });
  const [dismissedTick, setDismissedTick] = useState(0);
  const [editor, setEditor] = useState<ActiveWordEditor | null>(null);
  const [aiFilling, setAiFilling] = useState(false);
  const [savingWord, setSavingWord] = useState(false);

  async function refreshCacheData() {
    const [list, stats] = await Promise.all([
      listScreenTranslatorVocabAsync(),
      getScreenTranslatorCacheStatsAsync(),
    ]);
    setSavedVocabList(list);
    setCacheStats(stats);
  }

  useEffect(() => {
    if (getDictionaryEnabled()) {
      void ensureStarterSeeded().catch(() => {});
    }
    void refreshCacheData();
    const unsub = subscribeScreenTranslatorMessages((msg) => {
      if (msg.type === "cache-updated" || msg.type === "entry-added") {
        void refreshCacheData();
      }
    });
    return unsub;
  }, []);

  // 0-Token scan of recent history entries to find words missing from 228k dictionary AND ST cache
  useEffect(() => {
    let cancelled = false;
    const savedKeys = new Set(savedVocabList.map((v) => v.key));
    const dismissedKeys = getDismissedUnknownWords();

    async function scanVisible() {
      if (!getDictionaryEnabled()) {
        if (!cancelled) setUnknownByEntry({});
        return;
      }
      const nextMap: Record<string, string[]> = {};
      const recent = history.slice(0, 30);
      for (const item of recent) {
        if (cancelled) return;
        const scanRes =
          item.sourceLanguage === "Japanese"
            ? await scanJapaneseSentenceAsync(item.cleanedText)
            : null;
        const unknowns = extractUnknownWordsFromScan({
          text: item.cleanedText,
          sourceLanguage: item.sourceLanguage,
          coveredTokens: scanRes?.words ?? [],
          savedVocabKeys: savedKeys,
          dismissedKeys,
          maxResults: 5,
        });
        if (unknowns.length > 0) {
          nextMap[item.id] = unknowns;
        }
      }
      if (!cancelled) {
        setUnknownByEntry(nextMap);
      }
    }

    void scanVisible();
    return () => {
      cancelled = true;
    };
  }, [history, savedVocabList, dismissedTick]);

  async function handleAiFillWord() {
    if (!editor || aiFilling) return;
    setAiFilling(true);
    try {
      const routing = resolveLocalAiRouting(getLocalAiSettings(), {
        cloudSettings: getCloudAiSettings(),
      });
      const body = buildTranslateRequestPayload({
        text: editor.term,
        sourceLanguage: editor.sourceLanguage,
        targetLanguage: "Thai",
        task: "vocabulary",
        context: [editor.contextSentence],
        provider: routing.provider,
        localConfig: routing.localConfig ?? undefined,
        cloudConfig: routing.cloudConfig ?? undefined,
      });
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data?.success || !data?.data) {
        onError(data?.error?.message || "ให้ AI ช่วยเติมความหมายไม่สำเร็จ");
        return;
      }
      setEditor((prev) =>
        prev
          ? {
              ...prev,
              reading: data.data.reading || prev.reading,
              meaning: data.data.translatedText || prev.meaning,
            }
          : null
      );
    } catch {
      onError("เชื่อมต่อ AI เพื่อเติมความหมายไม่สำเร็จ");
    } finally {
      setAiFilling(false);
    }
  }

  async function handleSaveWordToStCache() {
    if (!editor || !editor.meaning.trim() || savingWord) return;
    setSavingWord(true);
    try {
      await saveScreenTranslatorVocabAsync({
        term: editor.term,
        reading: editor.reading.trim() || null,
        meaning: editor.meaning.trim(),
        sourceLanguage: editor.sourceLanguage,
        contextSentence: editor.contextSentence,
        contextTranslation: editor.contextTranslation,
        profileName: editor.profileName,
      });
      setEditor(null);
      await refreshCacheData();
      broadcastScreenTranslatorMessage({ type: "cache-updated" });
    } finally {
      setSavingWord(false);
    }
  }

  function handleDismissWord(term: string) {
    dismissUnknownWord(term);
    if (editor?.term === term) setEditor(null);
    setDismissedTick((t) => t + 1);
  }

  return (
    <div className="space-y-4">
      {/* Dialogue History Panel with Unknown Word Prompts */}
      <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-line dark:border-line-dark bg-ai-50/40 dark:bg-ai-700/10">
          <div className="flex items-center gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-ink dark:text-ink-dark">
              ประวัติบทสนทนา ({history.length})
            </h2>
            <span className="text-[11px] text-ink-soft dark:text-ink-dark/55">
              คลิกรายการเพื่อแสดงบน Overlay · ตรวจจับคำศัพท์ใหม่ที่ไม่มีในพจนานุกรมอัตโนมัติ (0 Token)
            </span>
          </div>
          {history.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              className="kotoba-btn focus-ring inline-flex items-center gap-1 text-xs text-ink-soft hover:text-vermilion"
            >
              <Trash2 size={12} />
              ล้างประวัติ
            </button>
          )}
        </div>

        <div className="divide-y divide-line/70 dark:divide-line-dark/70 max-h-[460px] overflow-y-auto">
          {history.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-ink-soft dark:text-ink-dark/50">
              ยังไม่มีประวัติการแปล — เปิด Auto-OCR, Game Hook, Clipboard หรือลองพิมพ์ข้อความด้านบน
            </p>
          ) : (
            history.map((item, idx) => {
              const active = idx === selectedIndex;
              const unknowns = unknownByEntry[item.id] ?? [];
              const isEditingThis = editor?.entryId === item.id;

              return (
                <div
                  key={item.id}
                  onClick={() => {
                    onSelectIndex(idx);
                    broadcastScreenTranslatorMessage({ type: "select-entry", entryId: item.id });
                  }}
                  className={`px-4 py-3 cursor-pointer transition-colors space-y-2 ${
                    active
                      ? "bg-ai-50/70 dark:bg-ai-700/20"
                      : "hover:bg-ai-50/30 dark:hover:bg-ai-700/10"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      {item.speaker && (
                        <span className="inline-flex items-center rounded-full bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300 font-jp">
                          {item.speaker}
                        </span>
                      )}
                      <p className="font-jp text-xs text-ink-soft dark:text-ink-dark/70 break-words">
                        {item.cleanedText}
                      </p>
                      <p className="text-sm font-medium text-ink dark:text-ink-dark break-words">
                        {item.translatedText}
                      </p>
                      {item.secondary && item.secondary.translatedText && (
                        <p className="text-xs text-sky-700 dark:text-sky-300 break-words">
                          [{item.secondary.providerLabel}] {item.secondary.translatedText}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px] text-ink-soft dark:text-ink-dark/50">
                        <span className="rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5">
                          {item.providerLabel} · {item.latencyMs}ms
                        </span>
                        <span>
                          {item.source === "clipboard"
                            ? "Clipboard"
                            : item.source === "ocr"
                              ? "Auto-OCR"
                              : item.source === "hook"
                                ? "Game Hook"
                                : "Manual"}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={translating}
                        onClick={(e) => {
                          e.stopPropagation();
                          onReloadEntry(item);
                        }}
                        title="แปลประโยคนี้ใหม่ (ข้ามแคช)"
                        className="kotoba-btn focus-ring p-1.5 rounded text-ink-soft hover:text-sky-600 dark:hover:text-sky-300 disabled:opacity-40"
                      >
                        <RefreshCw size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          saveSavedText({
                            id: generateId("saved"),
                            sourceLanguage: item.sourceLanguage,
                            originalText: item.cleanedText,
                            reading: item.reading ?? null,
                            translatedSummary: item.translatedText,
                            createdAt: new Date().toISOString(),
                            result: {
                              sourceLanguage: item.sourceLanguage,
                              word: item.cleanedText,
                              reading: item.reading ?? null,
                              meaning: [item.translatedText],
                              explanation: item.speaker
                                ? `ตัวละคร: ${item.speaker} · จาก ScreenTranslator`
                                : "จาก ScreenTranslator",
                              examples: [],
                              relatedWords: [],
                            },
                          });
                          setSavedEntryIds((prev) => ({ ...prev, [item.id]: true }));
                        }}
                        title={
                          savedEntryIds[item.id]
                            ? "บันทึกเข้า Saved Text แล้ว"
                            : "บันทึกเข้าหน้า Saved Text"
                        }
                        className={`kotoba-btn focus-ring p-1.5 rounded ${
                          savedEntryIds[item.id]
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-ink-soft hover:text-ai-600 dark:hover:text-ai-300"
                        }`}
                      >
                        {savedEntryIds[item.id] ? (
                          <BookmarkCheck size={14} />
                        ) : (
                          <Bookmark size={14} />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void exportCardToAnkiWithMedia({
                            word: item.cleanedText,
                            reading: item.reading,
                            meaning: item.translatedText,
                            sentence: item.cleanedText,
                            sentenceTranslation: item.translatedText,
                            language: item.sourceLanguage,
                          }).then((res) => {
                            if (!res.ok && res.error) onError(res.error);
                          });
                        }}
                        title="ส่งประโยคนี้เข้า Anki (AnkiConnect)"
                        className="kotoba-btn focus-ring rounded border border-line dark:border-line-dark px-2 py-1 text-[10px] font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/10"
                      >
                        Anki
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void speakWithConfiguredTts(item.cleanedText, item.sourceLanguage);
                        }}
                        title="ฟังเสียงต้นฉบับ"
                        className="kotoba-btn focus-ring p-1.5 rounded text-ink-soft hover:text-ai-600 dark:hover:text-ai-300"
                      >
                        <Volume2 size={14} />
                      </button>
                      {onDeleteEntry && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteEntry(item.id);
                          }}
                          title="ลบประวัติเฉพาะรายการนี้"
                          className="kotoba-btn focus-ring p-1.5 rounded text-ink-soft hover:text-vermilion"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Unknown Word Prompt Banner (only shown when terms are missing from 228k dict & ST cache) */}
                  {unknowns.length > 0 && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="rounded-lg border border-violet-500/30 bg-violet-500/[0.06] px-3 py-2 space-y-2"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <Sparkles size={12} className="text-violet-600 dark:text-violet-300 shrink-0" />
                        <span className="font-medium text-violet-900 dark:text-violet-200">
                          พบคำใหม่ที่ไม่มีในพจนานุกรม — เก็บลงแคช ScreenTranslator ไหม?
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {unknowns.map((term) => (
                            <span
                              key={term}
                              className="inline-flex items-center rounded-md border border-violet-500/40 bg-paper dark:bg-paper-dark overflow-hidden"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setEditor({
                                    entryId: item.id,
                                    term,
                                    reading: "",
                                    meaning:
                                      item.cleanedText.trim() === term ? item.translatedText : "",
                                    sourceLanguage: item.sourceLanguage,
                                    contextSentence: item.cleanedText,
                                    contextTranslation: item.translatedText,
                                    profileName: item.profileName ?? null,
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2 py-0.5 font-jp text-xs font-medium text-violet-800 dark:text-violet-200 hover:bg-violet-500/15"
                                title="คลิกเพื่อเก็บคำนี้เข้าแคช ScreenTranslator"
                              >
                                <Plus size={10} />
                                {term}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDismissWord(term)}
                                title="ข้ามคำนี้ (ไม่ต้องถามอีก)"
                                className="px-1 py-0.5 text-ink-soft hover:text-vermilion border-l border-violet-500/25"
                              >
                                <X size={10} />
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>

                      {isEditingThis && editor && (
                        <div className="rounded-md border border-violet-500/35 bg-paper dark:bg-paper-dark p-2.5 space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-ink dark:text-ink-dark">
                              เก็บคำศัพท์เข้าแคชเฉพาะ ScreenTranslator:{" "}
                              <span className="font-jp text-violet-700 dark:text-violet-300">
                                {editor.term}
                              </span>
                            </span>
                            <button
                              type="button"
                              disabled={aiFilling}
                              onClick={() => void handleAiFillWord()}
                              className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded border border-violet-500/40 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:text-violet-300 hover:bg-violet-500/10 disabled:opacity-50"
                            >
                              {aiFilling ? (
                                <Loader2 size={11} className="animate-spin" />
                              ) : (
                                <Sparkles size={11} />
                              )}
                              ให้ AI ช่วยเติมความหมาย
                            </button>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="text"
                              value={editor.reading}
                              onChange={(e) =>
                                setEditor((prev) =>
                                  prev ? { ...prev, reading: e.target.value } : null
                                )
                              }
                              placeholder="คำอ่าน (ไม่บังคับ เช่น まおうじょう)"
                              className="focus-ring rounded border border-line dark:border-line-dark bg-transparent px-2 py-1 text-xs font-jp text-ink dark:text-ink-dark"
                            />
                            <input
                              type="text"
                              value={editor.meaning}
                              onChange={(e) =>
                                setEditor((prev) =>
                                  prev ? { ...prev, meaning: e.target.value } : null
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && editor.meaning.trim()) {
                                  e.preventDefault();
                                  void handleSaveWordToStCache();
                                }
                              }}
                              placeholder="ความหมายไทย (เช่น ปราสาทจอมมาร)"
                              className="focus-ring rounded border border-line dark:border-line-dark bg-transparent px-2 py-1 text-xs text-ink dark:text-ink-dark"
                            />
                          </div>

                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditor(null)}
                              className="rounded border border-line dark:border-line-dark px-2.5 py-1 text-[11px] text-ink-soft hover:text-ink dark:hover:text-ink-dark"
                            >
                              ยกเลิก
                            </button>
                            <button
                              type="button"
                              disabled={!editor.meaning.trim() || savingWord}
                              onClick={() => void handleSaveWordToStCache()}
                              className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded bg-violet-600 hover:bg-violet-700 text-white px-3 py-1 text-[11px] font-medium disabled:opacity-45"
                            >
                              {savingWord ? (
                                <Loader2 size={11} className="animate-spin" />
                              ) : (
                                <Check size={11} />
                              )}
                              เก็บเข้าแคช ScreenTranslator
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Dedicated ScreenTranslator-Only Cache Manager */}
      <section className="rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wide text-ink dark:text-ink-dark flex items-center gap-1.5">
              <Database size={14} className="text-violet-600 dark:text-violet-400" />
              แคชเฉพาะของ ScreenTranslator (แยกจากแคชคำแปลหลักของเครื่อง)
            </h2>
            <p className="text-[11px] text-ink-soft dark:text-ink-dark/60 mt-0.5">
              เก็บคำแปลประโยคเกมและคำศัพท์ใหม่ที่กดบันทึกไว้ในฐานข้อมูลแยก{" "}
              <code className="font-mono">kotoba-screen-translator-cache-v1</code>{" "}
              ไม่ปนกับแคชหน้า Translation/OCR หลัก
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={cacheStats.translationCount === 0}
              onClick={async () => {
                await clearScreenTranslatorTranslationCacheAsync();
                await refreshCacheData();
                broadcastScreenTranslatorMessage({ type: "cache-updated" });
              }}
              className="kotoba-btn focus-ring rounded border border-line dark:border-line-dark px-2.5 py-1 text-[11px] text-ink-soft hover:text-vermilion disabled:opacity-40"
            >
              ล้างแคชคำแปล ST ({cacheStats.translationCount})
            </button>
            <button
              type="button"
              disabled={savedVocabList.length === 0}
              onClick={async () => {
                await clearScreenTranslatorVocabAsync();
                await refreshCacheData();
                broadcastScreenTranslatorMessage({ type: "cache-updated" });
              }}
              className="kotoba-btn focus-ring rounded border border-line dark:border-line-dark px-2.5 py-1 text-[11px] text-ink-soft hover:text-vermilion disabled:opacity-40"
            >
              ล้างคำศัพท์ ST ({savedVocabList.length})
            </button>
          </div>
        </div>

        {savedVocabList.length === 0 ? (
          <p className="text-[11px] text-ink-soft/75 dark:text-ink-dark/50 py-3 text-center rounded-lg border border-dashed border-line dark:border-line-dark">
            ยังไม่มีคำศัพท์ที่เก็บไว้ในแคช ScreenTranslator — เมื่อเจอคำใหม่ในประวัติด้านบน สามารถกดเก็บได้ทันที
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-52 overflow-y-auto pt-1">
            {savedVocabList.map((v) => (
              <div
                key={v.key}
                className="flex items-start justify-between gap-2 rounded-lg border border-line/80 dark:border-line-dark/80 px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-jp font-semibold text-ink dark:text-ink-dark truncate">
                      {v.term}
                    </span>
                    {v.reading && (
                      <span className="font-jp text-[11px] text-ink-soft dark:text-ink-dark/60 truncate">
                        ({v.reading})
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-ink-soft dark:text-ink-dark/80 break-words">
                    {v.meaning}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await deleteScreenTranslatorVocabAsync(v.key);
                    await refreshCacheData();
                    broadcastScreenTranslatorMessage({ type: "cache-updated" });
                  }}
                  aria-label={`ลบ ${v.term}`}
                  className="p-1 rounded text-ink-soft hover:text-vermilion shrink-0"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
