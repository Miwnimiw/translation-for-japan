"use client";

import { useEffect, useRef, useState } from "react";
import {
  Loader2,
  Trash2,
  Copy,
  Check,
  Languages,
  BookmarkPlus,
  Layers,
  Sparkles,
  ArrowRight,
} from "lucide-react";
import ResultCard from "@/components/ResultCard";
import SaveModal from "@/components/SaveModal";
import {
  SourceLanguage,
  TranslationResult,
  VocabularyEntry,
  FlashcardEntry,
  SavedTextEntry,
} from "@/lib/types";
import {
  saveVocabulary,
  addFlashcard,
  saveSavedText,
  getSavedTexts,
  updateSavedText,
  getSettings,
  normalizeLookupText,
  hasCompleteDeepAnalysis,
  findLocalTranslation,
  findLocalDeepAnalysis,
  saveCachedTranslation,
} from "@/lib/storage";
import { generateId } from "@/lib/id";
import {
  MAX_CONTEXT_SENTENCE_LENGTH,
  MAX_CONTEXT_SENTENCES,
  MAX_VOCABULARY_TEXT_LENGTH,
  TranslationData,
  VOCABULARY_LENGTH_ERROR_MESSAGE,
} from "@/lib/schemas";

type LangChoice = SourceLanguage | "auto";

const SESSION_CONTEXT_KEY = "kotoba.sessionContext.v1";

export default function TranslationPage() {
  const [text, setText] = useState("");
  const [language, setLanguage] = useState<LangChoice>("auto");
  const [loading, setLoading] = useState(false);
  const [loadingLang, setLoadingLang] = useState<LangChoice | null>(null);
  const [loadingVocab, setLoadingVocab] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Session-only 3-sentence context ring buffer (never persisted to localStorage)
  const [sessionContext, setSessionContext] = useState<string[]>([]);
  const [contextMode, setContextMode] = useState(true);

  // Phase 1 Translation Data
  const [translation, setTranslation] = useState<TranslationData | null>(null);

  // Phase 2 Vocabulary Explanation (optional deep dive)
  const [vocabResult, setVocabResult] = useState<TranslationResult | null>(null);

  const [copiedInput, setCopiedInput] = useState(false);
  const [copiedOutput, setCopiedOutput] = useState(false);
  const [savedTextSuccess, setSavedTextSuccess] = useState(false);
  const [savedVocab, setSavedVocab] = useState(false);
  const [savedCard, setSavedCard] = useState(false);
  const [vocabSuccessTick, setVocabSuccessTick] = useState(0);
  const [showSaveModal, setShowSaveModal] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const translateRequestIdRef = useRef(0);
  const translateAbortControllerRef = useRef<AbortController | null>(null);
  const vocabRequestIdRef = useRef(0);
  const vocabAbortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);
  const hasUserSelectedLanguageRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      translateRequestIdRef.current += 1;
      if (translateAbortControllerRef.current) {
        translateAbortControllerRef.current.abort();
        translateAbortControllerRef.current = null;
      }
      vocabRequestIdRef.current += 1;
      if (vocabAbortControllerRef.current) {
        vocabAbortControllerRef.current.abort();
        vocabAbortControllerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") {
      if (!hasUserSelectedLanguageRef.current) {
        const savedDefault = getSettings().defaultLanguage;
        if (savedDefault === "Japanese" || savedDefault === "English") {
          setLanguage(savedDefault);
        }
      }

      try {
        const rawCtx = window.sessionStorage.getItem(SESSION_CONTEXT_KEY);
        if (rawCtx) {
          const parsed = JSON.parse(rawCtx);
          if (Array.isArray(parsed)) {
            const valid = parsed
              .filter((item): item is string => typeof item === "string")
              .map((item) => normalizeLookupText(item))
              .filter((item) => item.length > 0 && item.length <= MAX_CONTEXT_SENTENCE_LENGTH)
              .slice(-MAX_CONTEXT_SENTENCES);
            setSessionContext(valid);
          }
        }
      } catch {
        // ignore corrupted session context
      }

      const pending = window.sessionStorage.getItem("kotoba.pendingTranslateText");
      if (pending) {
        setText(pending);
        window.sessionStorage.removeItem("kotoba.pendingTranslateText");
      }
    }
  }, []);

  function appendSessionContext(rawSentence: string) {
    const normalized = normalizeLookupText(rawSentence);
    if (!normalized || normalized.length > MAX_CONTEXT_SENTENCE_LENGTH) return;

    setSessionContext((prev) => {
      if (prev[prev.length - 1] === normalized) {
        return prev;
      }
      const next = [...prev.filter((item) => item !== normalized), normalized].slice(
        -MAX_CONTEXT_SENTENCES
      );
      if (typeof window !== "undefined") {
        try {
          window.sessionStorage.setItem(SESSION_CONTEXT_KEY, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
      }
      return next;
    });
  }

  function handleClearSessionContext() {
    setSessionContext([]);
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.removeItem(SESSION_CONTEXT_KEY);
      } catch {
        // ignore
      }
    }
  }

  function isAbortError(err: unknown, controller?: AbortController | null): boolean {
    return (
      Boolean(controller?.signal.aborted) ||
      (err instanceof DOMException && err.name === "AbortError") ||
      (err instanceof Error && err.name === "AbortError")
    );
  }

  function cancelActiveTranslateRequest() {
    translateRequestIdRef.current += 1;
    if (translateAbortControllerRef.current) {
      translateAbortControllerRef.current.abort();
      translateAbortControllerRef.current = null;
    }
  }

  function cancelActiveVocabRequest() {
    vocabRequestIdRef.current += 1;
    if (vocabAbortControllerRef.current) {
      vocabAbortControllerRef.current.abort();
      vocabAbortControllerRef.current = null;
    }
  }

  function getSelectedOrFullText(): string {
    const ta = textareaRef.current;
    if (!ta) return text;
    const selected = ta.value.substring(ta.selectionStart, ta.selectionEnd);
    return selected.trim() ? selected : text;
  }

  async function runTranslate(input: string, forcedLang?: LangChoice) {
    const trimmed = input.trim();
    if (!trimmed) {
      setError("กรุณาป้อนข้อความที่ต้องการแปลก่อน");
      return;
    }

    cancelActiveTranslateRequest();
    cancelActiveVocabRequest();
    const requestId = ++translateRequestIdRef.current;

    const langToUse = forcedLang || language;
    setError(null);
    setLoadingVocab(false);
    setSavedTextSuccess(false);
    setSavedVocab(false);
    setSavedCard(false);
    setVocabSuccessTick(0);

    const normalizedTrimmed = normalizeLookupText(trimmed);
    const activeContext = contextMode
      ? sessionContext
          .filter((line) => normalizeLookupText(line) !== normalizedTrimmed)
          .slice(-MAX_CONTEXT_SENTENCES)
      : [];

    if (activeContext.length === 0) {
      const localTranslation = findLocalTranslation(trimmed, langToUse);
      if (localTranslation) {
        const localDeep = findLocalDeepAnalysis(trimmed, localTranslation.sourceLanguage);
        setLoading(false);
        setLoadingLang(null);
        setTranslation(localTranslation);
        setVocabResult(localDeep);
        appendSessionContext(trimmed);
        return;
      }
    }

    const controller = new AbortController();
    translateAbortControllerRef.current = controller;

    setLoading(true);
    setLoadingLang(forcedLang || null);
    setTranslation(null);
    setVocabResult(null);

    try {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: trimmed,
          sourceLanguage: langToUse,
          targetLanguage: "Thai",
          task: "translation",
          ...(activeContext.length > 0 ? { context: activeContext } : {}),
        }),
        signal: controller.signal,
      });

      if (
        !isMountedRef.current ||
        requestId !== translateRequestIdRef.current ||
        controller.signal.aborted
      ) {
        return;
      }

      if (res.status === 499) {
        return;
      }

      const body = await res.json();
      if (
        !isMountedRef.current ||
        requestId !== translateRequestIdRef.current ||
        controller.signal.aborted
      ) {
        return;
      }

      if (!res.ok || !body.success) {
        const errorMsg =
          body?.error?.message || body?.error || "ไม่สามารถแปลข้อความได้ กรุณาลองใหม่อีกครั้ง";
        throw new Error(errorMsg);
      }

      const translatedData = body.data as TranslationData;
      if (activeContext.length === 0) {
        saveCachedTranslation(translatedData);
      }
      setTranslation(translatedData);
      appendSessionContext(trimmed);
    } catch (err) {
      if (
        isAbortError(err, controller) ||
        !isMountedRef.current ||
        requestId !== translateRequestIdRef.current
      ) {
        return;
      }
      setError(err instanceof Error ? err.message : "เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ");
    } finally {
      if (translateRequestIdRef.current === requestId) {
        translateAbortControllerRef.current = null;
        if (isMountedRef.current) {
          setLoading(false);
          setLoadingLang(null);
        }
      }
    }
  }

  function handleTranslateJapan() {
    const target = getSelectedOrFullText();
    hasUserSelectedLanguageRef.current = true;
    setLanguage("Japanese");
    runTranslate(target, "Japanese");
  }

  function handleTranslateEnglish() {
    const target = getSelectedOrFullText();
    hasUserSelectedLanguageRef.current = true;
    setLanguage("English");
    runTranslate(target, "English");
  }

  function handleTextareaKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Allow Japanese/CJK IME Enter key to confirm conversion without triggering translation.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (loading || !text.trim()) return;
      const target = getSelectedOrFullText();
      runTranslate(target, language);
    }
  }

  function upgradeMatchingSavedTextWithDeepAnalysis(
    targetText: string,
    effectiveLanguage: LangChoice,
    analysisResult: TranslationResult
  ) {
    const normalizedTarget = normalizeLookupText(targetText);
    const matchingEntry = getSavedTexts().find(
      (entry) =>
        normalizeLookupText(entry.originalText) === normalizedTarget &&
        (effectiveLanguage === "auto" || entry.sourceLanguage === effectiveLanguage) &&
        !hasCompleteDeepAnalysis(entry.result)
    );
    if (matchingEntry) {
      updateSavedText(matchingEntry.id, {
        result: analysisResult,
        reading: analysisResult.reading || matchingEntry.reading,
      });
    }
  }

  async function runDeepVocabularyExplanation() {
    const targetText = translation?.originalText || text.trim();
    if (!targetText) return;

    cancelActiveVocabRequest();
    const requestId = ++vocabRequestIdRef.current;

    if (targetText.length > MAX_VOCABULARY_TEXT_LENGTH) {
      setLoadingVocab(false);
      setError(VOCABULARY_LENGTH_ERROR_MESSAGE);
      return;
    }

    const effectiveLanguage: LangChoice = translation?.sourceLanguage || language;
    const localDeep = findLocalDeepAnalysis(targetText, effectiveLanguage);
    if (localDeep) {
      setLoadingVocab(false);
      setError(null);
      setVocabResult(localDeep);
      setVocabSuccessTick((t) => t + 1);
      upgradeMatchingSavedTextWithDeepAnalysis(targetText, effectiveLanguage, localDeep);
      return;
    }

    const controller = new AbortController();
    vocabAbortControllerRef.current = controller;

    setLoadingVocab(true);
    setError(null);
    try {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: targetText,
          sourceLanguage: effectiveLanguage,
          targetLanguage: "Thai",
          task: "vocabulary",
        }),
        signal: controller.signal,
      });

      if (
        !isMountedRef.current ||
        requestId !== vocabRequestIdRef.current ||
        controller.signal.aborted
      ) {
        return;
      }

      if (res.status === 499) {
        return;
      }

      const body = await res.json();
      if (
        !isMountedRef.current ||
        requestId !== vocabRequestIdRef.current ||
        controller.signal.aborted
      ) {
        return;
      }

      if (!res.ok || !body.success) {
        throw new Error(body?.error?.message || "ไม่สามารถวิเคราะห์คำศัพท์ได้");
      }

      const result = (body.data?.vocabularyDetails || body.result) as TranslationResult;
      setVocabResult(result);
      setVocabSuccessTick((t) => t + 1);
      upgradeMatchingSavedTextWithDeepAnalysis(targetText, effectiveLanguage, result);
    } catch (err) {
      if (
        isAbortError(err, controller) ||
        !isMountedRef.current ||
        requestId !== vocabRequestIdRef.current
      ) {
        return;
      }
      setError(err instanceof Error ? err.message : "เกิดข้อผิดพลาดในการวิเคราะห์คำศัพท์");
    } finally {
      if (vocabRequestIdRef.current === requestId) {
        vocabAbortControllerRef.current = null;
        if (isMountedRef.current) {
          setLoadingVocab(false);
        }
      }
    }
  }

  function handleClear() {
    cancelActiveTranslateRequest();
    cancelActiveVocabRequest();
    setLoading(false);
    setLoadingLang(null);
    setLoadingVocab(false);
    setText("");
    setTranslation(null);
    setVocabResult(null);
    setError(null);
    setShowSaveModal(false);
    setSavedTextSuccess(false);
    setSavedVocab(false);
    setSavedCard(false);
    setVocabSuccessTick(0);
  }

  async function handleCopyInput() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedInput(true);
      setTimeout(() => {
        if (isMountedRef.current) setCopiedInput(false);
      }, 1500);
    } catch {
      // ignore
    }
  }

  async function handleCopyOutput() {
    if (!translation?.translatedText) return;
    try {
      await navigator.clipboard.writeText(translation.translatedText);
      setCopiedOutput(true);
      setTimeout(() => {
        if (isMountedRef.current) setCopiedOutput(false);
      }, 1500);
    } catch {
      // ignore
    }
  }

  function handleSaveText() {
    if (!translation) return;

    const reading = translation.reading || vocabResult?.reading || null;
    const normalizedOriginal = normalizeLookupText(translation.originalText);
    const existingSaved = getSavedTexts().find(
      (entry) =>
        normalizeLookupText(entry.originalText) === normalizedOriginal &&
        entry.sourceLanguage === translation.sourceLanguage
    );

    const dummyResult: TranslationResult =
      vocabResult ||
      (existingSaved && hasCompleteDeepAnalysis(existingSaved.result)
        ? existingSaved.result
        : {
            sourceLanguage: translation.sourceLanguage,
            word: translation.originalText,
            reading: reading,
            meaning: [translation.translatedText],
            explanation: "",
            examples: [],
            relatedWords: [],
          });

    if (existingSaved) {
      updateSavedText(existingSaved.id, {
        originalText: translation.originalText,
        reading: reading || existingSaved.reading,
        translatedSummary: translation.translatedText,
        result: dummyResult,
      });
    } else {
      const entry: SavedTextEntry = {
        id: generateId("text"),
        originalText: translation.originalText,
        reading: reading,
        translatedSummary: translation.translatedText,
        result: dummyResult,
        sourceLanguage: translation.sourceLanguage,
        createdAt: new Date().toISOString(),
      };
      saveSavedText(entry);
    }

    setSavedTextSuccess(true);
    setTimeout(() => setSavedTextSuccess(false), 2000);
  }

  function vocabularyFromTranslation(t: TranslationData): VocabularyEntry {
    return {
      id: generateId("vocab"),
      sourceLanguage: t.sourceLanguage,
      word: t.originalText,
      reading: t.reading || null,
      meaning: [t.translatedText],
      explanation: `แปลจาก ${t.sourceLanguage} เป็นไทย`,
      examples: [],
      relatedWords: [],
      createdAt: new Date().toISOString(),
    };
  }

  function handleAddFlashcardFromTranslation() {
    if (!translation) return;
    const vocab = vocabularyFromTranslation(translation);
    const savedVocabEntry = saveVocabulary(vocab);

    const card: FlashcardEntry = {
      id: generateId("card"),
      vocabularyId: savedVocabEntry.id,
      word: savedVocabEntry.word,
      reading: savedVocabEntry.reading,
      meaning: [translation.translatedText],
      explanation: "",
      examples: [],
      language: savedVocabEntry.sourceLanguage,
      createdAt: new Date().toISOString(),
      reviewStatus: "new",
    };

    addFlashcard(card);
    setSavedCard(true);
    setTimeout(() => setSavedCard(false), 2000);
  }

  function handleSaveVocabResult() {
    if (!vocabResult) return;
    saveVocabulary({
      id: generateId("vocab"),
      sourceLanguage: vocabResult.sourceLanguage,
      word: vocabResult.word,
      reading: vocabResult.reading,
      partOfSpeech: vocabResult.partOfSpeech,
      meaning: vocabResult.meaning,
      explanation: vocabResult.explanation,
      usageNote: vocabResult.usageNote,
      kanjiBreakdown: vocabResult.kanjiBreakdown,
      examples: vocabResult.examples,
      relatedWords: vocabResult.relatedWords,
      grammarPoints: vocabResult.grammarPoints,
      createdAt: new Date().toISOString(),
    });
    setSavedVocab(true);
  }

  function handleAddFlashcardFromVocabResult() {
    if (!vocabResult) return;
    const savedVocabEntry = saveVocabulary({
      id: generateId("vocab"),
      sourceLanguage: vocabResult.sourceLanguage,
      word: vocabResult.word,
      reading: vocabResult.reading,
      partOfSpeech: vocabResult.partOfSpeech,
      meaning: vocabResult.meaning,
      explanation: vocabResult.explanation,
      usageNote: vocabResult.usageNote,
      kanjiBreakdown: vocabResult.kanjiBreakdown,
      examples: vocabResult.examples,
      relatedWords: vocabResult.relatedWords,
      grammarPoints: vocabResult.grammarPoints,
      createdAt: new Date().toISOString(),
    });

    addFlashcard({
      id: generateId("card"),
      vocabularyId: savedVocabEntry.id,
      word: vocabResult.word,
      reading: vocabResult.reading,
      meaning: vocabResult.meaning,
      explanation: vocabResult.explanation,
      examples: vocabResult.examples,
      language: vocabResult.sourceLanguage,
      createdAt: new Date().toISOString(),
      reviewStatus: "new",
    });
    setSavedVocab(true);
    setSavedCard(true);
  }

  return (
    <div className="max-w-3xl mx-auto px-5 sm:px-8 py-8 sm:py-10">
      <header className="mb-6">
        <h1 className="font-display text-2xl text-ink dark:text-ink-dark">Translation</h1>
        <p className="text-sm text-ink-soft dark:text-ink-dark/60 mt-1">
          แปลภาษาญี่ปุ่นและอังกฤษเป็นภาษาไทย พร้อมระบบวิเคราะห์คำศัพท์และไวยากรณ์
        </p>
      </header>

      {/* Language Selection & Session Context Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex flex-wrap gap-2">
          {(["auto", "Japanese", "English"] as LangChoice[]).map((lang) => (
            <button
              key={lang}
              onClick={() => {
                hasUserSelectedLanguageRef.current = true;
                setLanguage(lang);
              }}
              className={`kotoba-btn focus-ring text-xs font-medium rounded-full px-3.5 py-1.5 border ${
                language === lang
                  ? "bg-ai-600 border-ai-600 text-white"
                  : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
              }`}
            >
              {lang === "auto" ? "ตรวจจับอัตโนมัติ" : lang}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setContextMode((prev) => !prev)}
            title="ส่งประโยคก่อนหน้า (สูงสุด 3 ประโยคในเซสชันนี้) เพื่อช่วยแปลบทสนทนาต่อเนื่องให้แม่นยำขึ้น"
            className={`kotoba-btn focus-ring text-xs font-medium rounded-full px-3 py-1.5 border ${
              contextMode
                ? "bg-ai-50 dark:bg-ai-700/20 border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-200"
                : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/50"
            }`}
          >
            บริบทต่อเนื่อง ({sessionContext.length}/{MAX_CONTEXT_SENTENCES})
          </button>
          {sessionContext.length > 0 && (
            <button
              type="button"
              onClick={handleClearSessionContext}
              className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/50 hover:text-vermilion px-2 py-1 rounded"
            >
              ล้างบริบท
            </button>
          )}
        </div>
      </div>

      {/* Input Text Box */}
      <div className="border border-line dark:border-line-dark rounded-lg bg-paper dark:bg-paper-dark">
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleTextareaKeyDown}
          placeholder="พิมพ์หรือวางข้อความภาษาญี่ปุ่น/อังกฤษที่นี่... (Enter เพื่อแปล, Shift+Enter ขึ้นบรรทัดใหม่)"
          rows={5}
          className="focus-ring w-full resize-y bg-transparent px-4 py-3 text-[15px] text-ink dark:text-ink-dark placeholder:text-ink-soft/50 dark:placeholder:text-ink-dark/30 rounded-t-lg"
        />
        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-t border-line dark:border-line-dark">
          <button
            onClick={handleTranslateJapan}
            disabled={loading || !text.trim()}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 bg-ai-600 hover:bg-ai-700 text-white text-sm font-medium rounded px-3.5 py-2 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            {loading && loadingLang === "Japanese" ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Languages size={15} className="kotoba-icon-translate" />
            )}
            Translation for Japan
          </button>
          <button
            onClick={handleTranslateEnglish}
            disabled={loading || !text.trim()}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-sm text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-3.5 py-2 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            {loading && loadingLang === "English" ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Languages size={15} className="kotoba-icon-translate" />
            )}
            Translation for English
          </button>
          <div className="flex-1" />
          <button
            onClick={handleCopyInput}
            disabled={!text}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-sm text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark px-2 py-2 rounded disabled:opacity-40"
          >
            {copiedInput ? (
              <Check size={15} className="text-emerald-500 kotoba-icon-success-pop" />
            ) : (
              <Copy size={15} className="kotoba-icon-copy" />
            )}
            {copiedInput ? "Copied" : "Copy"}
          </button>
          <button
            onClick={handleClear}
            disabled={!text && !translation}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-sm text-ink-soft dark:text-ink-dark/60 hover:text-vermilion px-2 py-2 rounded disabled:opacity-40"
          >
            <Trash2 size={15} className="kotoba-icon-trash" />
            Clear
          </button>
        </div>
      </div>

      {/* Error Message */}
      {error && (
        <div className="kotoba-reveal mt-4 text-sm text-vermilion bg-vermilion/10 border border-vermilion/20 rounded-lg p-4">
          <p className="font-medium">เกิดข้อผิดพลาด</p>
          <p className="mt-0.5">{error}</p>
        </div>
      )}

      {/* Loading Indicator */}
      {loading && !translation && (
        <div className="kotoba-reveal mt-6 rounded-lg border border-ai-200/70 dark:border-ai-700/60 bg-ai-50/40 dark:bg-ai-700/10 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-sm text-ink-soft dark:text-ink-dark/70">
            <Loader2 size={16} className="animate-spin text-ai-600 dark:text-ai-300" />
            กำลังแปลข้อความด้วย Gemini...
          </div>
          <div className="h-1 w-full rounded-full bg-ai-200/60 dark:bg-ai-700/40 overflow-hidden">
            <div className="kotoba-progress-indeterminate h-full w-1/2 rounded-full bg-ai-600 dark:bg-ai-300" />
          </div>
        </div>
      )}

      {/* Phase 1: Translation Output Display */}
      {translation && (
        <div className="kotoba-reveal mt-6 border border-line dark:border-line-dark rounded-lg bg-paper dark:bg-paper-dark overflow-hidden">
          {/* Header Bar */}
          <div className="flex items-center justify-between px-5 py-3 border-b border-line dark:border-line-dark bg-ai-50/50 dark:bg-ai-700/10">
            <div className="flex items-center gap-2">
              <span className="text-xs uppercase tracking-wide font-medium text-ai-700 dark:text-ai-300">
                {translation.sourceLanguage}
              </span>
              <ArrowRight size={13} className="text-ink-soft dark:text-ink-dark/40" />
              <span className="text-xs uppercase tracking-wide font-medium text-ai-700 dark:text-ai-300">
                {translation.targetLanguage}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={handleCopyOutput}
                className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs text-ink-soft dark:text-ink-dark/60 hover:text-ai-600 dark:hover:text-ai-300 rounded px-2.5 py-1"
              >
                {copiedOutput ? (
                  <Check size={13} className="text-emerald-500 kotoba-icon-success-pop" />
                ) : (
                  <Copy size={13} className="kotoba-icon-copy" />
                )}
                {copiedOutput ? "Copied" : "Copy Translation"}
              </button>
            </div>
          </div>

          {/* Translation Body */}
          <div className="p-5 sm:p-6 space-y-4">
            <div>
              <p className="text-xs text-ink-soft dark:text-ink-dark/50 mb-1">คำแปลภาษาไทย:</p>
              <p className="text-xl sm:text-2xl text-ink dark:text-ink-dark font-medium leading-relaxed">
                {translation.translatedText}
              </p>
            </div>

            <div className="pt-3 border-t border-line dark:border-line-dark">
              <p className="text-xs text-ink-soft dark:text-ink-dark/50 mb-1">ข้อความต้นฉบับ:</p>
              <div className="flex flex-wrap items-baseline gap-x-2.5">
                <span
                  className={
                    translation.sourceLanguage === "Japanese"
                      ? "font-jp text-lg sm:text-xl font-medium text-ink dark:text-ink-dark"
                      : "text-lg sm:text-xl font-medium text-ink dark:text-ink-dark"
                  }
                >
                  {translation.originalText}
                </span>
                {translation.sourceLanguage === "Japanese" &&
                  translation.reading &&
                  translation.reading !== translation.originalText && (
                    <span className="font-jp text-sm sm:text-base text-ink-soft dark:text-ink-dark/60">
                      {translation.reading}
                    </span>
                  )}
              </div>
            </div>

            {/* Quick Action Buttons */}
            <div className="pt-2 flex flex-wrap items-center gap-2">
              <button
                onClick={handleSaveText}
                className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium rounded border border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-100 px-3.5 py-2 hover:bg-ai-50 dark:hover:bg-ai-700/20 ${
                  savedTextSuccess ? "kotoba-feedback-pop bg-ai-50 dark:bg-ai-700/20" : ""
                }`}
              >
                <BookmarkPlus
                  size={14}
                  className={savedTextSuccess ? "kotoba-icon-success-pop" : "kotoba-icon-bookmark"}
                />
                {savedTextSuccess ? "บันทึกข้อความแล้ว ✓" : "บันทึกข้อความ (Save Text)"}
              </button>

              <button
                onClick={handleAddFlashcardFromTranslation}
                className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium rounded border border-vermilion/40 text-vermilion px-3.5 py-2 hover:bg-vermilion/10 ${
                  savedCard ? "kotoba-feedback-pop bg-vermilion/10" : ""
                }`}
              >
                <Layers
                  size={14}
                  className={savedCard ? "kotoba-icon-success-pop" : "kotoba-icon-layers"}
                />
                {savedCard ? "เพิ่มลง Flashcards แล้ว ✓" : "สร้าง Flashcard"}
              </button>

              <button
                onClick={runDeepVocabularyExplanation}
                disabled={loadingVocab || !!vocabResult}
                className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium rounded bg-ai-600 text-white px-3.5 py-2 hover:bg-ai-700 disabled:opacity-50"
              >
                {loadingVocab ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : vocabResult ? (
                  <Sparkles
                    key={`vocab-done-${vocabSuccessTick}`}
                    size={14}
                    className={vocabSuccessTick > 0 ? "kotoba-sparkle-success" : undefined}
                  />
                ) : (
                  <Sparkles size={14} className="kotoba-icon-sparkle" />
                )}
                {vocabResult
                  ? "วิเคราะห์คำศัพท์เรียบร้อย"
                  : "วิเคราะห์คำศัพท์และไวยากรณ์เชิงลึก"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Deep Vocabulary & Grammar Result (When requested) */}
      {vocabResult && (
        <div className="mt-6">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50">
              การวิเคราะห์คำศัพท์และไวยากรณ์ (Detailed Breakdown)
            </h2>
          </div>
          <ResultCard
            result={vocabResult}
            onSaveVocabulary={handleSaveVocabResult}
            onAddFlashcard={handleAddFlashcardFromVocabResult}
            savedVocabulary={savedVocab}
            savedFlashcard={savedCard}
          />
        </div>
      )}

      {showSaveModal && translation && (
        <SaveModal
          word={translation.originalText}
          onSaveText={handleSaveText}
          onAddFlashcard={handleAddFlashcardFromTranslation}
          onReject={() => setShowSaveModal(false)}
        />
      )}
    </div>
  );
}
