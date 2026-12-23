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
  RotateCcw,
  X,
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
  findLocalDeepAnalysis,
  TRANSLATION_CACHE_PROMPT_VERSION,
  type TranslationCacheKeyParams,
} from "@/lib/storage";
import {
  getCachedTranslationAsync,
  setCachedTranslationAsync,
} from "@/lib/translation-cache-db";
import type { DictionaryHitMeta } from "@/lib/dictionary-types";
import {
  ensureStarterSeeded,
  getDictionaryEnabled,
  lookupLocalDictionaryAsync,
  recordDictionaryHit,
} from "@/lib/dictionary-db";
import { buildDictionaryHitView } from "@/lib/dictionary-ui";
import {
  getLocalSourceLookupPolicy,
  resolveCacheWriteParams,
  resolveLocalTranslationLookupAsync,
} from "@/lib/translation-lookup";
import { getLocalAiSettings } from "@/lib/local-ai-settings";
import {
  getCloudAiSettings,
  getCloudProviderDisplayName,
  type NonGeminiCloudProviderId,
} from "@/lib/cloud-ai-settings";
import {
  LOCAL_AI_ESCALATE_GEMINI_LABEL,
  LOCAL_AI_RETRY_GEMINI_LABEL,
  LOCAL_AI_RETRY_VOCAB_GEMINI_LABEL,
  buildCloudAiBadgeText,
  buildLocalAiBadgeText,
  buildTranslateRequestPayload,
  extractCloudFromCacheKey,
  extractModelFromCacheKey,
  resolveLocalAiRouting,
  type CloudRouteConfig,
  type RequestedTranslationProvider,
  type TranslationDisplaySource,
} from "@/lib/local-ai-ui";
import { generateId } from "@/lib/id";
import {
  MAX_CONTEXT_SENTENCE_LENGTH,
  MAX_CONTEXT_SENTENCES,
  MAX_VOCABULARY_TEXT_LENGTH,
  TranslationData,
  TranslationDataSchema,
  VocabularyResultSchema,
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
  const [contextMode, setContextMode] = useState(false);

  // Phase 1 Translation Data
  const [translation, setTranslation] = useState<TranslationData | null>(null);
  const [translationSource, setTranslationSource] = useState<TranslationDisplaySource | null>(null);
  const [localAiModel, setLocalAiModel] = useState<string | null>(null);
  const [cloudAiInfo, setCloudAiInfo] = useState<{
    preset: NonGeminiCloudProviderId;
    model: string;
  } | null>(null);
  const [loadingProvider, setLoadingProvider] = useState<RequestedTranslationProvider | null>(null);
  const [loadingCloudPreset, setLoadingCloudPreset] = useState<NonGeminiCloudProviderId | null>(null);
  const [retryGeminiParams, setRetryGeminiParams] = useState<TranslationCacheKeyParams | null>(null);
  const [retryVocabWithGemini, setRetryVocabWithGemini] = useState(false);
  const [dictionaryMeta, setDictionaryMeta] = useState<DictionaryHitMeta | null>(null);

  // Phase 2 Vocabulary Explanation (optional deep dive)
  const [vocabResult, setVocabResult] = useState<TranslationResult | null>(null);

  const [copiedInput, setCopiedInput] = useState(false);
  const [copiedOutput, setCopiedOutput] = useState(false);
  const [savedTextFeedback, setSavedTextFeedback] = useState<
    "created" | "updated-filled" | "updated-unchanged" | null
  >(null);
  const [savedVocab, setSavedVocab] = useState(false);
  const [savedCard, setSavedCard] = useState(false);
  const [pendingDupCard, setPendingDupCard] = useState<{
    target: "translation" | "vocab";
    card: FlashcardEntry;
  } | null>(null);
  const [vocabSuccessTick, setVocabSuccessTick] = useState(0);
  const [showSaveModal, setShowSaveModal] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const translateRequestIdRef = useRef(0);
  const translateAbortControllerRef = useRef<AbortController | null>(null);
  const vocabRequestIdRef = useRef(0);
  const vocabAbortControllerRef = useRef<AbortController | null>(null);
  const lastTranslateParamsRef = useRef<TranslationCacheKeyParams | null>(null);
  const savedTextTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedCardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
      if (savedTextTimerRef.current) {
        clearTimeout(savedTextTimerRef.current);
        savedTextTimerRef.current = null;
      }
      if (savedCardTimerRef.current) {
        clearTimeout(savedCardTimerRef.current);
        savedCardTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    try {
      if (getDictionaryEnabled()) {
        void ensureStarterSeeded().catch(() => {});
      }
    } catch {
      // Never throw or block rendering if storage/IndexedDB is unavailable.
    }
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
    setPendingDupCard(null);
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

  async function runTranslate(
    input: string,
    forcedLang?: LangChoice,
    options?: {
      forceRefresh?: boolean;
      forceProvider?: "gemini" | "cloud";
      capturedParams?: TranslationCacheKeyParams;
    }
  ) {
    const forceRefresh = Boolean(options?.forceRefresh);
    const trimmed = (options?.capturedParams?.text ?? input).trim();
    if (!trimmed) {
      setError("กรุณาป้อนข้อความที่ต้องการแปลก่อน");
      return;
    }

    cancelActiveTranslateRequest();
    cancelActiveVocabRequest();
    const requestId = ++translateRequestIdRef.current;

    const langToUse = options?.capturedParams?.sourceLanguage ?? forcedLang ?? language;
    setError(null);
    setLoadingVocab(false);
    setSavedTextFeedback(null);
    setSavedVocab(false);
    setSavedCard(false);
    setPendingDupCard(null);
    setVocabSuccessTick(0);
    setDictionaryMeta(null);
    setLocalAiModel(null);
    setCloudAiInfo(null);
    setRetryGeminiParams(null);
    setRetryVocabWithGemini(false);

    const normalizedTrimmed = normalizeLookupText(trimmed);
    const activeContext = options?.capturedParams
      ? [...(options.capturedParams.context ?? [])]
      : contextMode
        ? sessionContext
            .filter((line) => normalizeLookupText(line) !== normalizedTrimmed)
            .slice(-MAX_CONTEXT_SENTENCES)
        : [];

    // Capture cache key params once before lookup/request for race safety.
    const requestParams: TranslationCacheKeyParams = options?.capturedParams
      ? { ...options.capturedParams, context: activeContext, model: "" }
      : {
          text: trimmed,
          sourceLanguage: langToUse,
          targetLanguage: "Thai",
          task: "translation",
          context: activeContext,
          model: "",
          promptVersion: TRANSLATION_CACHE_PROMPT_VERSION,
        };

    const localAiSettings = getLocalAiSettings();
    const cloudAiSettings = getCloudAiSettings();
    const routing = resolveLocalAiRouting(localAiSettings, {
      forceProvider: options?.forceProvider,
      cloudSettings: cloudAiSettings,
    });

    // forceRefresh === true bypasses Saved Text, Cache v2, and Local Dictionary entirely
    // so explicit escalation ("แปลละเอียดด้วย Gemini AI" / "แปลใหม่") calls the target AI directly.
    const localLookupPolicy = getLocalSourceLookupPolicy({
      forceRefresh,
      context: requestParams.context,
    });
    if (!localLookupPolicy.skipAllLocalSources) {
      let matchedCacheModel: string | null = null;
      const getCachedForRouting = async (probeParams: TranslationCacheKeyParams) => {
        for (const candidateModel of routing.cacheProbeModels) {
          const hit = await getCachedTranslationAsync({
            ...probeParams,
            model: candidateModel,
          });
          if (hit) {
            matchedCacheModel = hit.model || candidateModel;
            return hit;
          }
        }
        return null;
      };

      const localHit = await resolveLocalTranslationLookupAsync({
        params: requestParams,
        savedTexts: localLookupPolicy.skipContextFreeSources ? [] : getSavedTexts(),
        getCachedAsync: getCachedForRouting,
        lookupDictionaryAsync: localLookupPolicy.skipContextFreeSources
          ? undefined
          : lookupLocalDictionaryAsync,
      });
      if (!isMountedRef.current || requestId !== translateRequestIdRef.current) {
        return;
      }
      if (localHit) {
        if (localHit.source === "dictionary") {
          recordDictionaryHit();
          lastTranslateParamsRef.current = requestParams;
          setLoading(false);
          setLoadingLang(null);
          setLoadingProvider(null);
          setTranslation(localHit.data);
          setTranslationSource("dictionary");
          setLocalAiModel(null);
          setDictionaryMeta(localHit.dictionaryMeta ?? null);
          setVocabResult(null);
          appendSessionContext(trimmed);
          return;
        }
        const cachedCloud =
          localHit.source === "cache" ? extractCloudFromCacheKey(matchedCacheModel) : null;
        const localDeep = findLocalDeepAnalysis(trimmed, localHit.data.sourceLanguage);
        lastTranslateParamsRef.current = requestParams;
        setLoading(false);
        setLoadingLang(null);
        setLoadingProvider(null);
        setLoadingCloudPreset(null);
        setTranslation(localHit.data);
        setTranslationSource(localHit.source);
        setLocalAiModel(
          localHit.source === "cache" ? extractModelFromCacheKey(matchedCacheModel) : null
        );
        setCloudAiInfo(
          cachedCloud ? { preset: cachedCloud.provider, model: cachedCloud.model } : null
        );
        setDictionaryMeta(null);
        setVocabResult(localDeep);
        appendSessionContext(trimmed);
        return;
      }
      setTranslation(null);
      setTranslationSource(null);
      setLocalAiModel(null);
      setCloudAiInfo(null);
      setDictionaryMeta(null);
      setVocabResult(null);
    }

    if (routing.missingModelError) {
      setLoading(false);
      setLoadingLang(null);
      setLoadingProvider(null);
      setLoadingCloudPreset(null);
      setError(routing.missingModelError);
      setRetryGeminiParams(requestParams);
      return;
    }

    const controller = new AbortController();
    translateAbortControllerRef.current = controller;

    setLoading(true);
    setLoadingLang(forceRefresh ? null : forcedLang || null);
    setLoadingProvider(routing.provider);
    setLoadingCloudPreset(routing.provider === "cloud" ? (routing.cloudConfig?.preset ?? null) : null);

    const executeRemoteTranslate = async (
      provider: RequestedTranslationProvider,
      localConfig?: { baseUrl: string; model: string },
      cloudConfig?: CloudRouteConfig
    ): Promise<{
      parsedData: TranslationData;
      provider: RequestedTranslationProvider;
      cloudPreset: NonGeminiCloudProviderId | null;
      modelUsed: string | null;
    } | null> => {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildTranslateRequestPayload({
            text: requestParams.text,
            sourceLanguage: requestParams.sourceLanguage,
            targetLanguage: requestParams.targetLanguage ?? "Thai",
            task: "translation",
            context: activeContext,
            provider,
            localConfig,
            cloudConfig,
          })
        ),
        signal: controller.signal,
      });

      if (controller.signal.aborted || res.status === 499) {
        return null;
      }

      const body = await res.json().catch(() => null);
      if (controller.signal.aborted) {
        return null;
      }

      if (!res.ok || !body?.success) {
        const errorMsg =
          body?.error?.message ||
          (typeof body?.error === "string" ? body.error : null) ||
          (provider === "local"
            ? "ไม่สามารถแปลข้อความด้วย Local AI ได้ กรุณาตรวจสอบ Ollama / LM Studio"
            : res.status === 429
              ? "โควตาการเรียกใช้ AI API เต็มชั่วคราว กรุณารอสักครู่ (พจนานุกรมในเครื่องยังใช้งานได้)"
              : "ไม่สามารถแปลข้อความได้ กรุณาลองใหม่อีกครั้ง");
        throw new Error(errorMsg);
      }

      const parsedData = TranslationDataSchema.safeParse(body.data);
      if (!parsedData.success || !parsedData.data.translatedText.trim()) {
        throw new Error("ข้อมูลคำแปลจากเซิร์ฟเวอร์ไม่ถูกต้อง");
      }

      const resolvedProvider: RequestedTranslationProvider =
        body.provider === "local" ? "local" : body.provider === "cloud" ? "cloud" : provider;
      const modelUsed =
        typeof body.modelUsed === "string" && body.modelUsed.trim()
          ? body.modelUsed.trim()
          : (localConfig?.model ?? cloudConfig?.model ?? null);
      const cloudPreset: NonGeminiCloudProviderId | null =
        resolvedProvider === "cloud"
          ? ((body.cloudPreset as NonGeminiCloudProviderId | undefined) ?? cloudConfig?.preset ?? null)
          : null;

      return { parsedData: parsedData.data, provider: resolvedProvider, cloudPreset, modelUsed };
    };

    try {
      let resolved: {
        parsedData: TranslationData;
        provider: RequestedTranslationProvider;
        cloudPreset: NonGeminiCloudProviderId | null;
        modelUsed: string | null;
      } | null = null;

      try {
        resolved = await executeRemoteTranslate(
          routing.provider,
          routing.localConfig,
          routing.cloudConfig
        );
      } catch (localErr) {
        if (isAbortError(localErr, controller)) {
          return;
        }
        if (routing.provider === "local" && routing.fallbackToGemini) {
          const fbProvider = routing.fallbackProvider ?? "gemini";
          if (isMountedRef.current && requestId === translateRequestIdRef.current) {
            setLoadingProvider(fbProvider);
            setLoadingCloudPreset(
              fbProvider === "cloud" ? (routing.fallbackCloudConfig?.preset ?? null) : null
            );
          }
          resolved = await executeRemoteTranslate(
            fbProvider,
            undefined,
            routing.fallbackCloudConfig
          );
        } else {
          if (
            routing.provider === "local" &&
            isMountedRef.current &&
            requestId === translateRequestIdRef.current
          ) {
            setRetryGeminiParams(requestParams);
          }
          throw localErr;
        }
      }

      if (!resolved) {
        return;
      }

      // Race-safe cache write with strict model isolation per engine/provider.
      const effectiveCacheModel =
        resolved.provider === "local"
          ? routing.cacheWriteModel
          : resolved.provider === "cloud"
            ? (routing.provider === "cloud"
                ? routing.cacheWriteModel
                : (routing.fallbackCacheWriteModel ?? ""))
            : "";
      const cacheWriteParams = resolveCacheWriteParams(
        { ...requestParams, model: effectiveCacheModel },
        resolved.parsedData
      );
      void setCachedTranslationAsync(cacheWriteParams, resolved.parsedData);

      if (!isMountedRef.current || requestId !== translateRequestIdRef.current) {
        return;
      }

      lastTranslateParamsRef.current = { ...cacheWriteParams, model: "" };
      setTranslation(resolved.parsedData);
      setTranslationSource(
        resolved.provider === "local"
          ? "local-ai"
          : resolved.provider === "cloud"
            ? "cloud-ai"
            : null
      );
      setLocalAiModel(resolved.provider === "local" ? resolved.modelUsed : null);
      setCloudAiInfo(
        resolved.provider === "cloud" && resolved.cloudPreset
          ? { preset: resolved.cloudPreset, model: resolved.modelUsed ?? "" }
          : null
      );
      setRetryGeminiParams(null);
      setDictionaryMeta(null);
      setVocabResult(null);
      appendSessionContext(requestParams.text);
    } catch (err) {
      if (
        isAbortError(err, controller) ||
        !isMountedRef.current ||
        requestId !== translateRequestIdRef.current
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : "";
      if (err instanceof TypeError || /failed to fetch|networkerror/i.test(msg)) {
        setError(
          "ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ AI ได้ในขณะนี้ (ออฟไลน์หรือเครือข่ายขัดข้อง) — พจนานุกรมในเครื่องยังใช้งานได้ตามปกติ"
        );
      } else {
        setError(msg || "เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ");
      }
    } finally {
      if (translateRequestIdRef.current === requestId) {
        translateAbortControllerRef.current = null;
        if (isMountedRef.current) {
          setLoading(false);
          setLoadingLang(null);
          setLoadingProvider(null);
          setLoadingCloudPreset(null);
        }
      }
    }
  }

  function handleRetranslate() {
    if (!translation || loading) return;
    const baseParams: TranslationCacheKeyParams = lastTranslateParamsRef.current ?? {
      text: translation.originalText,
      sourceLanguage: translation.sourceLanguage,
      targetLanguage: "Thai",
      task: "translation",
      context: [],
      model: "",
      promptVersion: TRANSLATION_CACHE_PROMPT_VERSION,
    };
    const shouldEscalateToCloud =
      translationSource === "dictionary" ||
      translationSource === "local-ai" ||
      (translationSource === "cache" && localAiModel !== null);
    void runTranslate(baseParams.text, baseParams.sourceLanguage, {
      forceRefresh: true,
      ...(shouldEscalateToCloud ? { forceProvider: "cloud" as const } : {}),
      capturedParams: baseParams,
    });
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

  async function runDeepVocabularyExplanation(options?: { forceProvider?: "gemini" }) {
    const targetText = translation?.originalText || text.trim();
    if (!targetText) return;

    cancelActiveVocabRequest();
    const requestId = ++vocabRequestIdRef.current;
    setPendingDupCard(null);
    setRetryVocabWithGemini(false);

    if (targetText.length > MAX_VOCABULARY_TEXT_LENGTH) {
      setLoadingVocab(false);
      setError(VOCABULARY_LENGTH_ERROR_MESSAGE);
      return;
    }

    const effectiveLanguage: LangChoice = translation?.sourceLanguage || language;
    const vocabParams: TranslationCacheKeyParams = {
      text: targetText,
      sourceLanguage: effectiveLanguage,
      targetLanguage: "Thai",
      task: "vocabulary",
      context: [],
      model: "",
      promptVersion: TRANSLATION_CACHE_PROMPT_VERSION,
    };

    const localAiSettings = getLocalAiSettings();
    const cloudAiSettings = getCloudAiSettings();
    const routing = resolveLocalAiRouting(localAiSettings, {
      forceProvider: options?.forceProvider,
      cloudSettings: cloudAiSettings,
    });

    if (options?.forceProvider !== "gemini") {
      const localDeep = findLocalDeepAnalysis(targetText, effectiveLanguage);
      if (localDeep) {
        setLoadingVocab(false);
        setError(null);
        setVocabResult(localDeep);
        setVocabSuccessTick((t) => t + 1);
        upgradeMatchingSavedTextWithDeepAnalysis(targetText, effectiveLanguage, localDeep);
        return;
      }

      const getCachedForRouting = async (probeParams: TranslationCacheKeyParams) => {
        for (const candidateModel of routing.cacheProbeModels) {
          const hit = await getCachedTranslationAsync({
            ...probeParams,
            model: candidateModel,
          });
          if (hit) return hit;
        }
        return null;
      };

      const cachedHit = await resolveLocalTranslationLookupAsync({
        params: vocabParams,
        savedTexts: [],
        getCachedAsync: getCachedForRouting,
      });
      if (!isMountedRef.current || requestId !== vocabRequestIdRef.current) {
        return;
      }
      if (cachedHit) {
        const parsedCachedVocab = VocabularyResultSchema.safeParse(
          cachedHit.data.vocabularyDetails
        );
        if (parsedCachedVocab.success) {
          const cachedResult = {
            ...parsedCachedVocab.data,
            reading: parsedCachedVocab.data.reading ?? null,
          } as TranslationResult;
          setLoadingVocab(false);
          setError(null);
          setVocabResult(cachedResult);
          setVocabSuccessTick((t) => t + 1);
          upgradeMatchingSavedTextWithDeepAnalysis(
            targetText,
            effectiveLanguage,
            cachedResult
          );
          return;
        }
      }
    }

    if (routing.missingModelError) {
      setLoadingVocab(false);
      setError(routing.missingModelError);
      setRetryVocabWithGemini(true);
      return;
    }

    const controller = new AbortController();
    vocabAbortControllerRef.current = controller;

    setLoadingVocab(true);
    setError(null);

    const executeVocabFetch = async (
      provider: RequestedTranslationProvider,
      localConfig?: { baseUrl: string; model: string },
      cloudConfig?: CloudRouteConfig
    ) => {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildTranslateRequestPayload({
            text: vocabParams.text,
            sourceLanguage: vocabParams.sourceLanguage,
            targetLanguage: vocabParams.targetLanguage ?? "Thai",
            task: "vocabulary",
            provider,
            localConfig,
            cloudConfig,
          })
        ),
        signal: controller.signal,
      });

      if (controller.signal.aborted || res.status === 499) {
        return null;
      }

      const body = await res.json().catch(() => null);
      if (controller.signal.aborted) {
        return null;
      }

      if (!res.ok || !body?.success) {
        throw new Error(body?.error?.message || "ไม่สามารถวิเคราะห์คำศัพท์ได้");
      }

      const parsedVocab = VocabularyResultSchema.safeParse(
        body.data?.vocabularyDetails || body.result
      );
      if (!parsedVocab.success) {
        throw new Error("ข้อมูลวิเคราะห์คำศัพท์จากเซิร์ฟเวอร์ไม่ถูกต้อง");
      }

      const parsedData = TranslationDataSchema.safeParse(body.data);
      const resolvedProvider: RequestedTranslationProvider =
        body.provider === "local" ? "local" : body.provider === "cloud" ? "cloud" : provider;
      return {
        parsedVocab: parsedVocab.data,
        parsedData: parsedData.success ? parsedData.data : null,
        provider: resolvedProvider,
      };
    };

    try {
      let resolved: Awaited<ReturnType<typeof executeVocabFetch>> = null;
      try {
        resolved = await executeVocabFetch(
          routing.provider,
          routing.localConfig,
          routing.cloudConfig
        );
      } catch (localErr) {
        if (isAbortError(localErr, controller)) {
          return;
        }
        if (routing.provider === "local" && routing.fallbackToGemini) {
          const fbProvider = routing.fallbackProvider ?? "gemini";
          resolved = await executeVocabFetch(fbProvider, undefined, routing.fallbackCloudConfig);
        } else {
          if (
            routing.provider === "local" &&
            isMountedRef.current &&
            requestId === vocabRequestIdRef.current
          ) {
            setRetryVocabWithGemini(true);
          }
          throw localErr;
        }
      }

      if (!resolved) {
        return;
      }

      const vocabResultValue = {
        ...resolved.parsedVocab,
        reading: resolved.parsedVocab.reading ?? null,
      } as TranslationResult;
      if (resolved.parsedData) {
        const effectiveCacheModel =
          resolved.provider === "local"
            ? routing.cacheWriteModel
            : resolved.provider === "cloud"
              ? (routing.provider === "cloud"
                  ? routing.cacheWriteModel
                  : (routing.fallbackCacheWriteModel ?? ""))
              : "";
        const vocabCacheWriteParams = resolveCacheWriteParams(
          { ...vocabParams, model: effectiveCacheModel },
          resolved.parsedVocab
        );
        void setCachedTranslationAsync(vocabCacheWriteParams, {
          ...resolved.parsedData,
          vocabularyDetails: resolved.parsedVocab,
        });
      }

      if (!isMountedRef.current || requestId !== vocabRequestIdRef.current) {
        return;
      }

      setRetryVocabWithGemini(false);
      setVocabResult(vocabResultValue);
      setVocabSuccessTick((t) => t + 1);
      upgradeMatchingSavedTextWithDeepAnalysis(targetText, effectiveLanguage, vocabResultValue);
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
    setLoadingProvider(null);
    setLoadingVocab(false);
    setText("");
    setTranslation(null);
    setTranslationSource(null);
    setLocalAiModel(null);
    setRetryGeminiParams(null);
    setRetryVocabWithGemini(false);
    setDictionaryMeta(null);
    lastTranslateParamsRef.current = null;
    setVocabResult(null);
    setError(null);
    setShowSaveModal(false);
    setSavedTextFeedback(null);
    setSavedVocab(false);
    setSavedCard(false);
    setPendingDupCard(null);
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
    setPendingDupCard(null);

    const reading = translation.reading || vocabResult?.reading || null;
    const normalizedOriginal = normalizeLookupText(translation.originalText);
    const existingBefore = getSavedTexts().find(
      (entry) =>
        normalizeLookupText(entry.originalText) === normalizedOriginal &&
        entry.sourceLanguage === translation.sourceLanguage
    );

    const entry: SavedTextEntry = {
      id: generateId("text"),
      originalText: translation.originalText,
      reading,
      translatedSummary: translation.translatedText,
      result: vocabResult || {
        sourceLanguage: translation.sourceLanguage,
        word: translation.originalText,
        reading,
        meaning: [translation.translatedText],
        explanation: "",
        examples: [],
        relatedWords: [],
      },
      sourceLanguage: translation.sourceLanguage,
      createdAt: new Date().toISOString(),
      ...(translationSource === "dictionary" ? { savedFrom: "dictionary" as const } : {}),
    };

    const res = saveSavedText(entry);
    let feedback: "created" | "updated-filled" | "updated-unchanged" = "created";
    if (res.status === "updated") {
      const changed =
        !existingBefore ||
        (existingBefore.reading ?? null) !== (res.entry.reading ?? null) ||
        existingBefore.translatedSummary !== res.entry.translatedSummary ||
        JSON.stringify(existingBefore.result) !== JSON.stringify(res.entry.result);
      feedback = changed ? "updated-filled" : "updated-unchanged";
    }

    setSavedTextFeedback(feedback);
    if (savedTextTimerRef.current) clearTimeout(savedTextTimerRef.current);
    savedTextTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setSavedTextFeedback(null);
      savedTextTimerRef.current = null;
    }, 3000);
  }

  function markTranslationCardAdded() {
    setSavedCard(true);
    if (savedCardTimerRef.current) clearTimeout(savedCardTimerRef.current);
    savedCardTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setSavedCard(false);
      savedCardTimerRef.current = null;
    }, 2000);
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

    const res = addFlashcard(card);
    if (res.duplicate) {
      setShowSaveModal(false);
      setPendingDupCard({ target: "translation", card });
      return;
    }

    setPendingDupCard(null);
    markTranslationCardAdded();
  }

  function handleSaveVocabResult() {
    if (!vocabResult) return;
    setPendingDupCard(null);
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

    const card: FlashcardEntry = {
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
    };

    const res = addFlashcard(card);
    setSavedVocab(true);
    if (res.duplicate) {
      setPendingDupCard({ target: "vocab", card });
      return;
    }

    setPendingDupCard(null);
    setSavedCard(true);
  }

  function handleConfirmAddDuplicateCard() {
    if (!pendingDupCard) return;
    const { target, card } = pendingDupCard;
    addFlashcard(card, { allowDuplicate: true });
    setPendingDupCard(null);
    if (target === "translation") {
      markTranslationCardAdded();
    } else {
      setSavedCard(true);
    }
  }

  const dictView =
    translationSource === "dictionary" && dictionaryMeta
      ? buildDictionaryHitView(dictionaryMeta)
      : null;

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
                setPendingDupCard(null);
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
          {retryGeminiParams && (
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                const params = retryGeminiParams;
                void runTranslate(params.text, params.sourceLanguage, {
                  forceRefresh: true,
                  forceProvider: "gemini",
                  capturedParams: params,
                });
              }}
              className="kotoba-btn focus-ring mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 bg-paper dark:bg-paper-dark border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
            >
              <RotateCcw size={12} />
              {LOCAL_AI_RETRY_GEMINI_LABEL}
            </button>
          )}
          {retryVocabWithGemini && !retryGeminiParams && (
            <button
              type="button"
              disabled={loadingVocab}
              onClick={() => void runDeepVocabularyExplanation({ forceProvider: "gemini" })}
              className="kotoba-btn focus-ring mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 bg-paper dark:bg-paper-dark border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
            >
              <RotateCcw size={12} />
              {LOCAL_AI_RETRY_VOCAB_GEMINI_LABEL}
            </button>
          )}
        </div>
      )}

      {/* Loading Indicator */}
      {loading && !translation && (
        <div className="kotoba-reveal mt-6 rounded-lg border border-ai-200/70 dark:border-ai-700/60 bg-ai-50/40 dark:bg-ai-700/10 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-sm text-ink-soft dark:text-ink-dark/70">
            <Loader2 size={16} className="animate-spin text-ai-600 dark:text-ai-300" />
            {loadingProvider === "local"
              ? "กำลังแปลข้อความด้วย AI ในเครื่อง..."
              : loadingProvider === "cloud" && loadingCloudPreset
                ? `กำลังแปลข้อความด้วย ${getCloudProviderDisplayName(loadingCloudPreset)}...`
                : "กำลังแปลข้อความด้วย Gemini..."}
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
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-line dark:border-line-dark bg-ai-50/50 dark:bg-ai-700/10">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs uppercase tracking-wide font-medium text-ai-700 dark:text-ai-300">
                {translation.sourceLanguage}
              </span>
              <ArrowRight size={13} className="text-ink-soft dark:text-ink-dark/40" />
              <span className="text-xs uppercase tracking-wide font-medium text-ai-700 dark:text-ai-300">
                {translation.targetLanguage}
              </span>
              {translationSource && (
                <span
                  className={
                    translationSource === "dictionary"
                      ? "inline-flex items-center rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 px-2 py-0.5 text-[11px] font-medium"
                      : translationSource === "local-ai" ||
                          (translationSource === "cache" && localAiModel !== null)
                        ? "inline-flex items-center rounded-full bg-teal-500/10 text-teal-700 dark:text-teal-300 border border-teal-500/30 px-2 py-0.5 text-[11px] font-medium"
                        : translationSource === "cloud-ai" ||
                            (translationSource === "cache" && cloudAiInfo !== null)
                          ? "inline-flex items-center rounded-full bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/30 px-2 py-0.5 text-[11px] font-medium"
                          : "inline-flex items-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 px-2 py-0.5 text-[11px] font-medium"
                  }
                >
                  {translationSource === "dictionary"
                    ? (dictView?.badgeText ?? "จากพจนานุกรมในเครื่อง (0 Token)")
                    : translationSource === "local-ai"
                      ? buildLocalAiBadgeText(localAiModel)
                      : translationSource === "cloud-ai" && cloudAiInfo
                        ? buildCloudAiBadgeText(cloudAiInfo.preset, cloudAiInfo.model)
                        : translationSource === "saved"
                          ? "จากคลังที่บันทึกไว้"
                          : localAiModel !== null
                            ? buildLocalAiBadgeText(localAiModel, { fromCache: true })
                            : cloudAiInfo !== null
                              ? buildCloudAiBadgeText(cloudAiInfo.preset, cloudAiInfo.model, {
                                  fromCache: true,
                                })
                              : "จากแคช (0 Token)"}
                </span>
              )}
              {dictView?.deinflectionPill && (
                <span className="inline-flex items-center rounded-full bg-indigo-500/5 text-indigo-700/90 dark:text-indigo-200/90 border border-indigo-500/20 px-2 py-0.5 text-[11px]">
                  {dictView.deinflectionPill}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {translationSource && (
                <button
                  type="button"
                  onClick={handleRetranslate}
                  disabled={loading}
                  className="kotoba-btn focus-ring inline-flex items-center gap-1 text-xs font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-2.5 py-1 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
                >
                  {loading ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <RotateCcw size={12} />
                  )}
                  {translationSource === "dictionary"
                    ? (dictView?.escalateLabel ?? "แปลละเอียดด้วย AI")
                    : translationSource === "local-ai" ||
                        (translationSource === "cache" && localAiModel !== null)
                      ? LOCAL_AI_ESCALATE_GEMINI_LABEL
                      : "แปลใหม่"}
                </button>
              )}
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
              {dictView?.coverageHint && (
                <p className="mt-1.5 text-xs text-ink-soft dark:text-ink-dark/60">
                  {dictView.coverageHint}
                </p>
              )}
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
                  savedTextFeedback ? "kotoba-feedback-pop bg-ai-50 dark:bg-ai-700/20" : ""
                }`}
              >
                <BookmarkPlus
                  size={14}
                  className={savedTextFeedback ? "kotoba-icon-success-pop" : "kotoba-icon-bookmark"}
                />
                {savedTextFeedback === "created"
                  ? "บันทึกข้อความแล้ว ✓"
                  : savedTextFeedback === "updated-filled"
                    ? "มีข้อความนี้อยู่แล้ว (อัปเดตข้อมูลที่ขาดให้แล้ว)"
                    : savedTextFeedback === "updated-unchanged"
                      ? "มีข้อความนี้อยู่ในคลังแล้ว"
                      : "บันทึกข้อความ (Save Text)"}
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
                onClick={() => void runDeepVocabularyExplanation()}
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

            {pendingDupCard?.target === "translation" && (
              <div className="kotoba-reveal flex flex-wrap items-center justify-between gap-2 text-xs rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-200">
                <span>มีการ์ดคำนี้อยู่แล้ว</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleConfirmAddDuplicateCard}
                    className="kotoba-btn focus-ring text-xs font-medium rounded border border-amber-600/40 px-2.5 py-1 hover:bg-amber-500/15"
                  >
                    เพิ่มอยู่ดี
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingDupCard(null)}
                    aria-label="ปิดการแจ้งเตือน"
                    className="kotoba-btn focus-ring p-1 rounded hover:bg-amber-500/15"
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
            )}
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
            flashcardDuplicateNotice={pendingDupCard?.target === "vocab"}
            onAddFlashcardAnyway={handleConfirmAddDuplicateCard}
            onDismissFlashcardDuplicate={() => setPendingDupCard(null)}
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
