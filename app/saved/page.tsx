"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search, Trash2, Copy, Check, Layers, Pencil, X, ChevronRight,
  Sparkles, Loader2, BookmarkPlus,
} from "lucide-react";
import ResultCard from "@/components/ResultCard";
import { SavedTextEntry, FlashcardEntry, SourceLanguage, TranslationResult } from "@/lib/types";
import {
  getSavedTexts,
  deleteSavedText,
  updateSavedText,
  addFlashcard,
  saveVocabulary,
  hasCompleteDeepAnalysis,
  findLocalDeepAnalysis,
  TRANSLATION_CACHE_PROMPT_VERSION,
  type TranslationCacheKeyParams,
} from "@/lib/storage";
import {
  getCachedTranslationAsync,
  setCachedTranslationAsync,
} from "@/lib/translation-cache-db";
import { resolveLocalTranslationLookupAsync } from "@/lib/translation-lookup";
import { TranslationDataSchema, VocabularyResultSchema } from "@/lib/schemas";
import { generateId } from "@/lib/id";

type LangFilter = "all" | SourceLanguage;

export default function SavedTextPage() {
  const [entries, setEntries] = useState<SavedTextEntry[]>([]);
  const [query, setQuery] = useState("");
  const [langFilter, setLangFilter] = useState<LangFilter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [justAddedId, setJustAddedId] = useState<string | null>(null);
  const [pendingRowDupCard, setPendingRowDupCard] = useState<{
    entryId: string;
    card: FlashcardEntry;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // ── Deep Analysis State ──────────────────────────────────────────────────
  const [deepAnalysisResult, setDeepAnalysisResult] = useState<TranslationResult | null>(null);
  const [deepAnalysisLoading, setDeepAnalysisLoading] = useState(false);
  const [deepAnalysisError, setDeepAnalysisError] = useState<string | null>(null);
  const [deepAnalysisSavedVocab, setDeepAnalysisSavedVocab] = useState(false);
  const [deepAnalysisSavedCard, setDeepAnalysisSavedCard] = useState(false);
  const [pendingModalDupCard, setPendingModalDupCard] = useState<FlashcardEntry | null>(null);
  const [deepAnalysisSuccessTick, setDeepAnalysisSuccessTick] = useState(0);
  const deepAnalysisRequestIdRef = useRef(0);
  const deepAnalysisAbortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  const cancelActiveDeepAnalysis = useCallback(() => {
    deepAnalysisRequestIdRef.current += 1;
    if (deepAnalysisAbortControllerRef.current) {
      deepAnalysisAbortControllerRef.current.abort();
      deepAnalysisAbortControllerRef.current = null;
    }
  }, []);

  function isAbortError(err: unknown, controller?: AbortController | null): boolean {
    return (
      Boolean(controller?.signal.aborted) ||
      (err instanceof DOMException && err.name === "AbortError") ||
      (err instanceof Error && err.name === "AbortError")
    );
  }

  useEffect(() => {
    isMountedRef.current = true;
    setEntries(getSavedTexts());
    const onStorage = () => {
      setEntries(getSavedTexts());
    };
    window.addEventListener("storage", onStorage);
    return () => {
      isMountedRef.current = false;
      window.removeEventListener("storage", onStorage);
      cancelActiveDeepAnalysis();
    };
  }, [cancelActiveDeepAnalysis]);

  const filtered = useMemo(() => {
    return entries.filter((e) => {
      if (langFilter !== "all" && e.sourceLanguage !== langFilter) return false;
      if (!query.trim()) return true;
      const q = query.toLowerCase();
      return (
        e.result.word.toLowerCase().includes(q) ||
        e.originalText.toLowerCase().includes(q) ||
        e.translatedSummary.toLowerCase().includes(q)
      );
    });
  }, [entries, query, langFilter]);

  function handleDelete(id: string) {
    if (openId === id) {
      cancelActiveDeepAnalysis();
      setOpenId(null);
    }
    if (pendingRowDupCard?.entryId === id) {
      setPendingRowDupCard(null);
    }
    deleteSavedText(id);
    setEntries(getSavedTexts());
    setConfirmDeleteId(null);
  }

  function startEdit(entry: SavedTextEntry) {
    setPendingRowDupCard(null);
    setEditingId(entry.id);
    setEditDraft(entry.originalText);
  }

  function saveEdit(id: string) {
    updateSavedText(id, { originalText: editDraft, savedFrom: undefined });
    setEntries(getSavedTexts());
    setEditingId(null);
  }

  async function handleCopy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        if (isMountedRef.current) {
          setCopiedKey((cur) => (cur === key ? null : cur));
        }
      }, 1500);
    } catch {
      // ignore
    }
  }

  function handleAddFlashcard(entry: SavedTextEntry) {
    const r = entry.result;
    const savedVocab = saveVocabulary({
      id: generateId("vocab"),
      sourceLanguage: r.sourceLanguage,
      word: r.word,
      reading: r.reading ?? entry.reading ?? null,
      partOfSpeech: r.partOfSpeech,
      meaning: r.meaning,
      explanation: r.explanation,
      usageNote: r.usageNote,
      kanjiBreakdown: r.kanjiBreakdown,
      examples: r.examples,
      relatedWords: r.relatedWords,
      grammarPoints: r.grammarPoints,
      createdAt: new Date().toISOString(),
    });
    const card: FlashcardEntry = {
      id: generateId("card"),
      vocabularyId: savedVocab.id,
      word: savedVocab.word,
      reading: savedVocab.reading,
      meaning: savedVocab.meaning,
      explanation: savedVocab.explanation,
      examples: savedVocab.examples,
      language: savedVocab.sourceLanguage,
      createdAt: new Date().toISOString(),
      reviewStatus: "new",
    };
    const res = addFlashcard(card);
    if (res.duplicate) {
      setPendingRowDupCard({ entryId: entry.id, card });
      return;
    }
    setPendingRowDupCard(null);
    setJustAddedId(entry.id);
    setTimeout(() => {
      if (isMountedRef.current) {
        setJustAddedId((cur) => (cur === entry.id ? null : cur));
      }
    }, 1500);
  }

  function handleConfirmAddRowDuplicateCard() {
    if (!pendingRowDupCard) return;
    const { entryId, card } = pendingRowDupCard;
    addFlashcard(card, { allowDuplicate: true });
    setPendingRowDupCard(null);
    setJustAddedId(entryId);
    setTimeout(() => {
      if (isMountedRef.current) {
        setJustAddedId((cur) => (cur === entryId ? null : cur));
      }
    }, 1500);
  }

  const openEntry = entries.find((e) => e.id === openId) || null;
  const openEntryHasCompleteAnalysis = openEntry ? hasCompleteDeepAnalysis(openEntry.result) : false;

  // ── Deep Analysis: reset and abort when modal closes or switches entry ────
  useEffect(() => {
    cancelActiveDeepAnalysis();
    setDeepAnalysisResult(null);
    setDeepAnalysisError(null);
    setDeepAnalysisLoading(false);
    setDeepAnalysisSavedVocab(false);
    setDeepAnalysisSavedCard(false);
    setPendingModalDupCard(null);
    setDeepAnalysisSuccessTick(0);
  }, [openId, cancelActiveDeepAnalysis]);

  async function handleDeepAnalysis(
    entry: SavedTextEntry,
    options?: { forceRefresh?: boolean }
  ) {
    const forceRefresh = Boolean(options?.forceRefresh);
    const vocabParams: TranslationCacheKeyParams = {
      text: entry.originalText,
      sourceLanguage: entry.sourceLanguage,
      targetLanguage: "Thai",
      task: "vocabulary",
      context: [],
      model: "",
      promptVersion: TRANSLATION_CACHE_PROMPT_VERSION,
    };

    if (!forceRefresh) {
      if (hasCompleteDeepAnalysis(deepAnalysisResult)) {
        cancelActiveDeepAnalysis();
        setDeepAnalysisLoading(false);
        return;
      }
      if (hasCompleteDeepAnalysis(entry.result)) {
        cancelActiveDeepAnalysis();
        setDeepAnalysisLoading(false);
        setDeepAnalysisResult(entry.result);
        return;
      }
    }

    cancelActiveDeepAnalysis();
    const requestId = ++deepAnalysisRequestIdRef.current;

    if (!forceRefresh) {
      const localAnalysis = findLocalDeepAnalysis(entry.originalText, entry.sourceLanguage);
      if (localAnalysis) {
        updateSavedText(entry.id, {
          result: localAnalysis,
          reading: localAnalysis.reading || entry.reading,
        });
        setEntries(getSavedTexts());
        setDeepAnalysisLoading(false);
        setDeepAnalysisResult(localAnalysis);
        setDeepAnalysisSuccessTick((t) => t + 1);
        return;
      }

      const cachedHit = await resolveLocalTranslationLookupAsync({
        params: vocabParams,
        savedTexts: [],
        getCachedAsync: getCachedTranslationAsync,
      });
      if (!isMountedRef.current || requestId !== deepAnalysisRequestIdRef.current) {
        return;
      }
      if (cachedHit?.data.vocabularyDetails) {
        const parsedCached = VocabularyResultSchema.safeParse(cachedHit.data.vocabularyDetails);
        if (parsedCached.success) {
          const cachedResult = parsedCached.data as TranslationResult;
          if (!hasCompleteDeepAnalysis(entry.result)) {
            updateSavedText(entry.id, {
              result: cachedResult,
              reading: cachedResult.reading || entry.reading,
            });
            setEntries(getSavedTexts());
          }
          setDeepAnalysisLoading(false);
          setDeepAnalysisResult(cachedResult);
          setDeepAnalysisSuccessTick((t) => t + 1);
          return;
        }
      }
    }

    const controller = new AbortController();
    deepAnalysisAbortControllerRef.current = controller;

    setDeepAnalysisLoading(true);
    if (!forceRefresh) {
      setDeepAnalysisResult(null);
    }
    setDeepAnalysisError(null);
    setDeepAnalysisSavedVocab(false);
    setDeepAnalysisSavedCard(false);
    setPendingModalDupCard(null);
    try {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: vocabParams.text,
          sourceLanguage: vocabParams.sourceLanguage,
          targetLanguage: "Thai",
          task: "vocabulary",
        }),
        signal: controller.signal,
      });

      if (controller.signal.aborted || res.status === 499) {
        return;
      }

      const body = await res.json();
      if (controller.signal.aborted) {
        return;
      }

      if (!res.ok || !body?.success) {
        throw new Error(body?.error?.message || "ไม่สามารถวิเคราะห์ข้อความได้");
      }

      const parsedData = TranslationDataSchema.safeParse(body.data);
      const parsedVocab = VocabularyResultSchema.safeParse(
        body.data?.vocabularyDetails || body.result
      );
      if (!parsedData.success || !parsedVocab.success) {
        throw new Error("ข้อมูลผลการวิเคราะห์จากเซิร์ฟเวอร์ไม่ถูกต้อง");
      }

      // Race-safe cache write (overwrites cache entry only).
      void setCachedTranslationAsync(vocabParams, {
        ...parsedData.data,
        vocabularyDetails: parsedVocab.data,
      });

      if (!isMountedRef.current || requestId !== deepAnalysisRequestIdRef.current) {
        return;
      }

      const result = parsedVocab.data as TranslationResult;
      // Never silently overwrite an existing complete deep analysis stored in Saved Text
      // (especially on "วิเคราะห์ใหม่"); only fill when the Saved Text entry had none yet.
      if (!forceRefresh && !hasCompleteDeepAnalysis(entry.result)) {
        updateSavedText(entry.id, {
          result,
          reading: result.reading || entry.reading,
        });
        setEntries(getSavedTexts());
      }
      setDeepAnalysisResult(result);
      setDeepAnalysisSuccessTick((t) => t + 1);
    } catch (err) {
      if (
        isAbortError(err, controller) ||
        !isMountedRef.current ||
        requestId !== deepAnalysisRequestIdRef.current
      ) {
        return;
      }
      setDeepAnalysisError(err instanceof Error ? err.message : "เกิดข้อผิดพลาดในการวิเคราะห์");
    } finally {
      if (deepAnalysisRequestIdRef.current === requestId) {
        deepAnalysisAbortControllerRef.current = null;
        if (isMountedRef.current) {
          setDeepAnalysisLoading(false);
        }
      }
    }
  }

  function handleDeepAnalysisSaveVocab() {
    const activeResult =
      deepAnalysisResult ?? (openEntry && hasCompleteDeepAnalysis(openEntry.result) ? openEntry.result : null);
    if (!activeResult) return;
    saveVocabulary({
      id: generateId("vocab"),
      sourceLanguage: activeResult.sourceLanguage,
      word: activeResult.word,
      reading: activeResult.reading,
      partOfSpeech: activeResult.partOfSpeech,
      meaning: activeResult.meaning,
      explanation: activeResult.explanation,
      usageNote: activeResult.usageNote,
      kanjiBreakdown: activeResult.kanjiBreakdown,
      examples: activeResult.examples,
      relatedWords: activeResult.relatedWords,
      grammarPoints: activeResult.grammarPoints,
      createdAt: new Date().toISOString(),
    });
    setDeepAnalysisSavedVocab(true);
  }

  function handleDeepAnalysisAddFlashcard() {
    const activeResult =
      deepAnalysisResult ?? (openEntry && hasCompleteDeepAnalysis(openEntry.result) ? openEntry.result : null);
    if (!activeResult) return;
    const savedVocab = saveVocabulary({
      id: generateId("vocab"),
      sourceLanguage: activeResult.sourceLanguage,
      word: activeResult.word,
      reading: activeResult.reading,
      partOfSpeech: activeResult.partOfSpeech,
      meaning: activeResult.meaning,
      explanation: activeResult.explanation,
      usageNote: activeResult.usageNote,
      kanjiBreakdown: activeResult.kanjiBreakdown,
      examples: activeResult.examples,
      relatedWords: activeResult.relatedWords,
      grammarPoints: activeResult.grammarPoints,
      createdAt: new Date().toISOString(),
    });
    const card: FlashcardEntry = {
      id: generateId("card"),
      vocabularyId: savedVocab.id,
      word: activeResult.word,
      reading: activeResult.reading,
      meaning: activeResult.meaning,
      explanation: activeResult.explanation,
      examples: activeResult.examples,
      language: activeResult.sourceLanguage,
      createdAt: new Date().toISOString(),
      reviewStatus: "new",
    };
    const res = addFlashcard(card);
    setDeepAnalysisSavedVocab(true);
    if (res.duplicate) {
      setPendingModalDupCard(card);
      return;
    }
    setPendingModalDupCard(null);
    setDeepAnalysisSavedCard(true);
  }

  function handleConfirmAddModalDuplicateCard() {
    if (!pendingModalDupCard) return;
    addFlashcard(pendingModalDupCard, { allowDuplicate: true });
    setPendingModalDupCard(null);
    setDeepAnalysisSavedCard(true);
  }

  return (
    <div className="max-w-3xl mx-auto px-5 sm:px-8 py-8 sm:py-10">
      <header className="mb-6">
        <h1 className="font-display text-2xl text-ink dark:text-ink-dark">Saved Text</h1>
        <p className="text-sm text-ink-soft dark:text-ink-dark/60 mt-1">
          ข้อความและคำศัพท์ที่คุณบันทึกไว้ ({entries.length} รายการ)
        </p>
      </header>

      <div className="flex flex-col sm:flex-row gap-2 mb-5">
        <div className="kotoba-search-field relative flex-1">
          <Search size={15} className="kotoba-icon-search absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft dark:text-ink-dark/40 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ค้นหาคำศัพท์หรือข้อความ..."
            className="focus-ring w-full border border-line dark:border-line-dark rounded bg-transparent pl-9 pr-3 py-2 text-sm text-ink dark:text-ink-dark placeholder:text-ink-soft/50 dark:placeholder:text-ink-dark/30"
          />
        </div>
        <div className="flex gap-1.5">
          {(["all", "Japanese", "English"] as LangFilter[]).map((l) => (
            <button
              key={l}
              onClick={() => setLangFilter(l)}
              className={`kotoba-btn focus-ring text-xs font-medium rounded-full px-3 py-2 border ${
                langFilter === l
                  ? "bg-ai-600 border-ai-600 text-white"
                  : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
              }`}
            >
              {l === "all" ? "All" : l}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="text-sm text-ink-soft dark:text-ink-dark/50 py-10 text-center">
          {entries.length === 0 ? "ยังไม่มีข้อความที่บันทึกไว้" : "ไม่พบรายการที่ตรงกับการค้นหา"}
        </p>
      ) : (
        <ul className="space-y-2">
          {filtered.map((entry) => (
            <li key={entry.id} className="kotoba-card border border-line dark:border-line-dark hover:border-ai-300/80 dark:hover:border-ai-500/70 rounded-lg">
              {editingId === entry.id ? (
                <div className="p-4">
                  <textarea
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    rows={3}
                    className="focus-ring w-full border border-line dark:border-line-dark rounded bg-transparent px-3 py-2 text-sm text-ink dark:text-ink-dark"
                  />
                  <div className="flex gap-2 mt-2">
                    <button
                      onClick={() => saveEdit(entry.id)}
                      className="kotoba-btn focus-ring text-xs font-medium bg-ai-600 text-white rounded px-3 py-1.5 hover:bg-ai-700"
                    >
                      Save
                    </button>
                    <button
                      onClick={() => setEditingId(null)}
                      className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 rounded px-3 py-1.5"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <div className="group flex items-center gap-3 p-4">
                    <button
                      onClick={() => {
                        setPendingRowDupCard(null);
                        setOpenId(entry.id);
                      }}
                      className="focus-ring flex-1 min-w-0 text-left"
                    >
                    <div className="flex items-baseline gap-2">
                      <span
                        className={
                          entry.sourceLanguage === "Japanese"
                            ? "font-jp text-base text-ink dark:text-ink-dark"
                            : "font-medium text-base text-ink dark:text-ink-dark"
                        }
                      >
                        {entry.originalText}
                      </span>
                      {entry.sourceLanguage === "Japanese" &&
                        (entry.reading || entry.result?.reading) &&
                        (entry.reading || entry.result?.reading) !== entry.originalText && (
                          <span className="font-jp text-xs text-ink-soft dark:text-ink-dark/50">
                            {entry.reading || entry.result?.reading}
                          </span>
                        )}
                      <span className="text-[10px] uppercase text-ai-600 dark:text-ai-300 shrink-0">
                        {entry.sourceLanguage}
                      </span>
                    </div>
                    <p className="text-sm text-ink-soft dark:text-ink-dark/60 truncate mt-0.5">
                      {entry.translatedSummary}
                    </p>
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => handleCopy(entry.originalText, entry.id)}
                      aria-label="Copy"
                      className="kotoba-btn focus-ring p-1.5 text-ink-soft hover:text-ai-600 dark:text-ink-dark/50 dark:hover:text-ai-300 rounded"
                    >
                      {copiedKey === entry.id ? (
                        <Check size={15} className="text-emerald-500 kotoba-icon-success-pop" />
                      ) : (
                        <Copy size={15} className="kotoba-icon-copy" />
                      )}
                    </button>
                    <button
                      onClick={() => handleAddFlashcard(entry)}
                      aria-label="Add to Flashcards"
                      className={`kotoba-btn focus-ring p-1.5 rounded ${
                        justAddedId === entry.id
                          ? "kotoba-feedback-pop text-vermilion"
                          : "text-ink-soft hover:text-vermilion dark:text-ink-dark/50"
                      }`}
                    >
                      {justAddedId === entry.id ? (
                        <Check size={15} className="kotoba-icon-success-pop" />
                      ) : (
                        <Layers size={15} className="kotoba-icon-layers" />
                      )}
                    </button>
                    <button
                      onClick={() => startEdit(entry)}
                      aria-label="Edit"
                      className="kotoba-btn focus-ring p-1.5 text-ink-soft hover:text-ai-600 dark:text-ink-dark/50 dark:hover:text-ai-300 rounded"
                    >
                      <Pencil size={15} className="kotoba-icon-edit" />
                    </button>
                    <button
                      onClick={() => setConfirmDeleteId(entry.id)}
                      aria-label="Delete"
                      className="kotoba-btn focus-ring p-1.5 text-ink-soft hover:text-vermilion dark:text-ink-dark/50 rounded"
                    >
                      <Trash2 size={15} className="kotoba-icon-trash" />
                    </button>
                    <ChevronRight size={16} className="kotoba-arrow-nudge text-ink-soft/40 dark:text-ink-dark/30" />
                  </div>
                </div>
                {pendingRowDupCard?.entryId === entry.id && (
                  <div className="kotoba-reveal mx-4 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
                    <span className="text-ink dark:text-ink-dark">มีการ์ดคำนี้อยู่แล้ว</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleConfirmAddRowDuplicateCard}
                        className="kotoba-btn focus-ring rounded border border-vermilion/40 bg-paper dark:bg-paper-dark px-2.5 py-1 text-xs font-medium text-vermilion hover:bg-vermilion/10"
                      >
                        เพิ่มอยู่ดี
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingRowDupCard(null)}
                        aria-label="ปิดข้อความแจ้งเตือน"
                        className="kotoba-btn focus-ring rounded p-1 text-ink-soft hover:text-ink dark:text-ink-dark/60 dark:hover:text-ink-dark"
                      >
                        <X size={13} className="kotoba-icon-close" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {openEntry && (
        <div
          className="kotoba-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-ink/40 dark:bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="kotoba-modal-panel w-full max-w-xl max-h-[90vh] overflow-y-auto bg-paper dark:bg-paper-dark rounded-lg shadow-xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-4 py-2 sticky top-0 bg-paper dark:bg-paper-dark border-b border-line dark:border-line-dark">
              <span className="text-xs font-medium text-ink-soft dark:text-ink-dark/60 uppercase tracking-wide">
                รายละเอียดข้อความที่บันทึก
              </span>
              <button
                onClick={() => setOpenId(null)}
                aria-label="ปิด"
                className="kotoba-btn focus-ring p-1.5 text-ink-soft hover:text-ink dark:text-ink-dark/60 rounded"
              >
                <X size={18} className="kotoba-icon-close" />
              </button>
            </div>

            <div className="px-4 pb-4 pt-3 space-y-4">
              {/* Original text info */}
              <div className="rounded-lg bg-ai-50/50 dark:bg-ai-700/10 border border-line dark:border-line-dark px-4 py-3.5">
                <div className="flex items-center justify-between mb-1.5">
                  <p className="text-xs text-ink-soft dark:text-ink-dark/50">ข้อความต้นฉบับ:</p>
                  <button
                    onClick={() => handleCopy(openEntry.originalText, "modal")}
                    aria-label="Copy"
                    className="kotoba-btn focus-ring inline-flex items-center gap-1 text-xs text-ink-soft dark:text-ink-dark/60 hover:text-ai-600 dark:hover:text-ai-300 rounded px-2 py-0.5"
                  >
                    {copiedKey === "modal" ? (
                      <Check size={13} className="text-emerald-500 kotoba-icon-success-pop" />
                    ) : (
                      <Copy size={13} className="kotoba-icon-copy" />
                    )}
                    {copiedKey === "modal" ? "Copied" : "Copy"}
                  </button>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-2.5">
                  <span
                    className={
                      openEntry.sourceLanguage === "Japanese"
                        ? "font-jp text-xl sm:text-2xl font-semibold text-ink dark:text-ink-dark"
                        : "text-xl sm:text-2xl font-semibold text-ink dark:text-ink-dark"
                    }
                  >
                    {openEntry.originalText}
                  </span>
                  {openEntry.sourceLanguage === "Japanese" &&
                    (openEntry.reading || openEntry.result?.reading) &&
                    (openEntry.reading || openEntry.result?.reading) !== openEntry.originalText && (
                      <span className="font-jp text-base sm:text-lg text-ink-soft dark:text-ink-dark/60">
                        {openEntry.reading || openEntry.result?.reading}
                      </span>
                    )}
                </div>
                <div className="mt-3 pt-2.5 border-t border-line/60 dark:border-line-dark/60">
                  <span className="text-[10px] uppercase font-bold tracking-wider text-ai-600 dark:text-ai-300 block mb-1">
                    {openEntry.sourceLanguage}
                  </span>
                  <p className="text-base text-ink dark:text-ink-dark font-medium leading-relaxed">
                    {openEntry.translatedSummary}
                  </p>
                </div>
              </div>

              {/* Deep Analysis Button */}
              {!deepAnalysisResult && !openEntryHasCompleteAnalysis && !deepAnalysisLoading && (
                <button
                  onClick={() => handleDeepAnalysis(openEntry)}
                  className="kotoba-btn focus-ring w-full inline-flex items-center justify-center gap-2 text-sm font-medium rounded-lg bg-ai-600 text-white px-4 py-2.5 hover:bg-ai-700"
                >
                  <Sparkles size={16} className="kotoba-icon-sparkle" />
                  วิเคราะห์คำศัพท์และไวยากรณ์เชิงลึก
                </button>
              )}

              {/* Loading */}
              {deepAnalysisLoading && (
                <div className="kotoba-reveal rounded-lg border border-ai-200/70 dark:border-ai-700/60 bg-ai-50/40 dark:bg-ai-700/10 p-4 space-y-2.5">
                  <div className="flex items-center justify-center gap-2 text-sm text-ink-soft dark:text-ink-dark/70">
                    <Loader2 size={16} className="animate-spin text-ai-600 dark:text-ai-300" />
                    กำลังวิเคราะห์ด้วย AI...
                  </div>
                  <div className="h-1 w-full rounded-full bg-ai-200/60 dark:bg-ai-700/40 overflow-hidden">
                    <div className="kotoba-progress-indeterminate h-full w-1/2 rounded-full bg-ai-600 dark:bg-ai-300" />
                  </div>
                </div>
              )}

              {/* Error */}
              {deepAnalysisError && (
                <div className="kotoba-reveal text-sm text-vermilion bg-vermilion/10 border border-vermilion/20 rounded-lg p-4">
                  <p className="font-medium">เกิดข้อผิดพลาด</p>
                  <p className="mt-0.5">{deepAnalysisError}</p>
                  <button
                    onClick={() =>
                      void handleDeepAnalysis(openEntry, {
                        forceRefresh: openEntryHasCompleteAnalysis || Boolean(deepAnalysisResult),
                      })
                    }
                    className="mt-2 text-xs underline hover:no-underline"
                  >
                    ลองใหม่อีกครั้ง
                  </button>
                </div>
              )}

              {/* Deep Analysis Result */}
              {deepAnalysisResult && (
                <div className="kotoba-reveal">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 flex items-center gap-1.5">
                      {deepAnalysisSuccessTick > 0 && (
                        <Sparkles
                          key={`saved-sparkle-${deepAnalysisSuccessTick}`}
                          size={12}
                          className="kotoba-sparkle-success text-ai-600 dark:text-ai-300"
                        />
                      )}
                      การวิเคราะห์คำศัพท์และไวยากรณ์
                    </h3>
                    <button
                      disabled={deepAnalysisLoading}
                      onClick={() => void handleDeepAnalysis(openEntry, { forceRefresh: true })}
                      className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/40 hover:text-ai-600 rounded px-1.5 py-0.5 flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Sparkles size={12} className="kotoba-icon-sparkle" /> วิเคราะห์ใหม่
                    </button>
                  </div>
                  <ResultCard
                    result={deepAnalysisResult}
                    onSaveVocabulary={handleDeepAnalysisSaveVocab}
                    onAddFlashcard={handleDeepAnalysisAddFlashcard}
                    savedVocabulary={deepAnalysisSavedVocab}
                    savedFlashcard={deepAnalysisSavedCard}
                    flashcardDuplicateNotice={Boolean(pendingModalDupCard)}
                    onAddFlashcardAnyway={handleConfirmAddModalDuplicateCard}
                    onDismissFlashcardDuplicate={() => setPendingModalDupCard(null)}
                  />
                </div>
              )}

              {/* Original ResultCard (existing vocab data) */}
              {!deepAnalysisResult && !deepAnalysisLoading && openEntryHasCompleteAnalysis && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50">
                      ข้อมูลคำศัพท์ที่บันทึกไว้
                    </h3>
                    <button
                      disabled={deepAnalysisLoading}
                      onClick={() => void handleDeepAnalysis(openEntry, { forceRefresh: true })}
                      className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/40 hover:text-ai-600 rounded px-1.5 py-0.5 flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Sparkles size={12} className="kotoba-icon-sparkle" /> วิเคราะห์ใหม่
                    </button>
                  </div>
                  <ResultCard
                    result={openEntry.result}
                    onSaveVocabulary={handleDeepAnalysisSaveVocab}
                    onAddFlashcard={handleDeepAnalysisAddFlashcard}
                    savedVocabulary={deepAnalysisSavedVocab}
                    savedFlashcard={deepAnalysisSavedCard}
                    flashcardDuplicateNotice={Boolean(pendingModalDupCard)}
                    onAddFlashcardAnyway={handleConfirmAddModalDuplicateCard}
                    onDismissFlashcardDuplicate={() => setPendingModalDupCard(null)}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {confirmDeleteId && (
        <div
          className="kotoba-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-ink/40 dark:bg-black/60 px-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="kotoba-modal-panel w-full max-w-sm bg-paper dark:bg-paper-dark border border-line dark:border-line-dark rounded-lg shadow-xl p-5">
            <h3 className="font-display text-lg text-ink dark:text-ink-dark">ลบรายการนี้?</h3>
            <p className="text-sm text-ink-soft dark:text-ink-dark/60 mt-1">
              การลบไม่สามารถย้อนกลับได้
            </p>
            <div className="mt-4 flex gap-2">
              <button
                onClick={() => handleDelete(confirmDeleteId)}
                className="kotoba-btn focus-ring flex-1 rounded bg-vermilion text-white text-sm font-medium py-2 hover:opacity-90"
              >
                Delete
              </button>
              <button
                onClick={() => setConfirmDeleteId(null)}
                className="kotoba-btn focus-ring flex-1 rounded border border-line dark:border-line-dark text-sm text-ink dark:text-ink-dark py-2 hover:bg-ink/5 dark:hover:bg-white/5"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
