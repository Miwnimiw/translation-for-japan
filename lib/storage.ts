import {
  AppSettings,
  FlashcardEntry,
  KanjiBreakdown,
  SavedTextEntry,
  SourceLanguage,
  TranslationResult,
  VocabularyEntry,
} from "./types";
import { TranslationData } from "./schemas";
import {
  CachedTranslationValue,
  TRANSLATION_CACHE_MAX_ENTRIES,
  TRANSLATION_CACHE_MAX_TEXT_LENGTH,
  TRANSLATION_CACHE_PROMPT_VERSION,
  TranslationCacheEntry,
  TranslationCacheKeyParams,
  buildTranslationCacheKey,
  isValidTranslationCacheEntry,
  lruInsert,
  lruTouch,
  normalizeLookupText,
  normalizeTranslationCacheParams,
} from "./translation-cache";

export {
  TRANSLATION_CACHE_MAX_ENTRIES,
  TRANSLATION_CACHE_MAX_TEXT_LENGTH,
  TRANSLATION_CACHE_PROMPT_VERSION,
  buildTranslationCacheKey,
  isValidTranslationCacheEntry,
  lruInsert,
  lruTouch,
  normalizeLookupText,
};
export type {
  CachedTranslationValue,
  TranslationCacheEntry,
  TranslationCacheKeyParams,
};

export type StoredVocabularyEntry = VocabularyEntry & {
  kanjiBreakdown?: KanjiBreakdown[];
};

export interface SaveSavedTextResult {
  status: "created" | "updated";
  entry: SavedTextEntry;
}

export interface AddFlashcardOptions {
  allowDuplicate?: boolean;
}

export type AddFlashcardResult =
  | { duplicate: false; entry: FlashcardEntry }
  | { duplicate: true; entry: FlashcardEntry };

const KEYS = {
  vocabulary: "kotoba.vocabulary.v1",
  savedText: "kotoba.savedText.v1",
  flashcards: "kotoba.flashcards.v1",
  settings: "kotoba.settings.v1",
  translationCache: "kotoba.translationCache.v1",
} as const;

const DEFAULT_SETTINGS: AppSettings = {
  defaultLanguage: "Japanese",
  theme: "light",
};

function isBrowser() {
  return typeof window !== "undefined";
}

function read<T>(key: string, fallback: T): T {
  if (!isBrowser()) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    // Corrupted data should never crash the app — fall back silently.
    return fallback;
  }
}

function write<T>(key: string, value: T) {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.error("Storage write failed", key, err);
  }
}

// ---------- Normalization & Local-First Lookup ----------

export function hasCompleteDeepAnalysis(
  result: TranslationResult | null | undefined
): result is TranslationResult {
  return Boolean(
    result &&
      typeof result.explanation === "string" &&
      result.explanation.trim().length > 0 &&
      Array.isArray(result.meaning) &&
      result.meaning.some((m) => typeof m === "string" && m.trim().length > 0)
  );
}

function isLanguageCompatible(
  entryLanguage: SourceLanguage,
  requestedLanguage?: SourceLanguage | "auto"
): boolean {
  if (!requestedLanguage || requestedLanguage === "auto") return true;
  return entryLanguage === requestedLanguage;
}

function isSyntheticTranslationVocabStub(entry: StoredVocabularyEntry): boolean {
  const isStubExplanation = /^แปลจาก (Japanese|English) เป็นไทย$/.test(
    (entry.explanation || "").trim()
  );
  const hasRichFields = Boolean(
    (entry.examples && entry.examples.length > 0) ||
      (entry.relatedWords && entry.relatedWords.length > 0) ||
      (entry.kanjiBreakdown && entry.kanjiBreakdown.length > 0) ||
      (entry.grammarPoints && entry.grammarPoints.length > 0) ||
      entry.partOfSpeech ||
      entry.usageNote
  );
  return isStubExplanation && !hasRichFields;
}

export function findLocalTranslation(
  text: string,
  sourceLanguage?: SourceLanguage | "auto"
): TranslationData | null {
  const normalized = normalizeLookupText(text);
  if (!normalized) return null;

  const entry = getSavedTexts().find(
    (t) =>
      normalizeLookupText(t.originalText) === normalized &&
      typeof t.translatedSummary === "string" &&
      t.translatedSummary.trim().length > 0 &&
      isLanguageCompatible(t.sourceLanguage, sourceLanguage)
  );

  if (entry) {
    return {
      originalText: entry.originalText,
      reading: entry.reading ?? entry.result?.reading ?? null,
      translatedText: entry.translatedSummary,
      sourceLanguage: entry.sourceLanguage,
      targetLanguage: "Thai",
    };
  }

  const candidateLanguages: Array<SourceLanguage | "auto"> =
    sourceLanguage === "Japanese" || sourceLanguage === "English"
      ? [sourceLanguage]
      : ["auto", "Japanese", "English"];

  for (const candidateLang of candidateLanguages) {
    const hit = getCachedTranslation({
      text,
      sourceLanguage: candidateLang,
      targetLanguage: "Thai",
      task: "translation",
      context: [],
    });
    if (hit) {
      return hit.translation;
    }
  }

  return null;
}

// ---------- Persistent Local Translation Cache ----------

function readTranslationCacheEntries(): TranslationCacheEntry[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(KEYS.translationCache);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Silently drop legacy-shape or invalid entries without throwing.
    return parsed.filter(isValidTranslationCacheEntry);
  } catch {
    return [];
  }
}

function writeTranslationCacheEntries(entries: readonly TranslationCacheEntry[]): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(KEYS.translationCache, JSON.stringify(entries));
  } catch {
    // On QuotaExceededError or similar write failure, shrink cache by half and retry once.
    try {
      const keepCount = entries.length > 1 ? Math.floor(entries.length / 2) : 0;
      const shrunk = keepCount > 0 ? entries.slice(entries.length - keepCount) : [];
      window.localStorage.setItem(KEYS.translationCache, JSON.stringify(shrunk));
    } catch {
      // Cache is an optimization only — never throw to the caller.
    }
  }
}

export function getCachedTranslation(
  params: TranslationCacheKeyParams
): TranslationCacheEntry | null {
  if (!isBrowser()) return null;
  const normalizedText = normalizeLookupText(params.text);
  if (!normalizedText) return null;

  const key = buildTranslationCacheKey(params);
  const current = readTranslationCacheEntries();
  const { entries, hit } = lruTouch(current, key, Date.now());
  if (!hit) return null;

  writeTranslationCacheEntries(entries);
  return hit;
}

export function setCachedTranslation(
  params: TranslationCacheKeyParams,
  translation: CachedTranslationValue
): TranslationCacheEntry | null {
  if (!isBrowser()) return null;
  if (typeof params.text !== "string" || params.text.length > TRANSLATION_CACHE_MAX_TEXT_LENGTH) {
    return null;
  }
  const normalized = normalizeTranslationCacheParams(params);
  if (!normalized.normalizedText) return null;
  if (!translation || typeof translation.translatedText !== "string" || !translation.translatedText.trim()) {
    return null;
  }

  const now = Date.now();
  const key = buildTranslationCacheKey(params);
  const entry: TranslationCacheEntry = {
    key,
    text: params.text,
    translation,
    sourceLanguage: normalized.sourceLanguage,
    targetLanguage: normalized.targetLanguage,
    task: normalized.task,
    context: normalized.context,
    model: normalized.model,
    promptVersion: normalized.promptVersion,
    createdAt: now,
    lastUsedAt: now,
  };

  const current = readTranslationCacheEntries();
  const next = lruInsert(current, entry, TRANSLATION_CACHE_MAX_ENTRIES);
  writeTranslationCacheEntries(next);
  return entry;
}

export function getCachedTranslations(): TranslationCacheEntry[] {
  return readTranslationCacheEntries();
}

/**
 * Backward-compatible thin wrapper for existing UI callers (app/ocr/page.tsx, app/translation/page.tsx).
 * Delegates directly to setCachedTranslation using the new key format.
 */
export function saveCachedTranslation(data: TranslationData): void {
  setCachedTranslation(
    {
      text: data.originalText,
      sourceLanguage: data.sourceLanguage,
      targetLanguage: data.targetLanguage,
      task: "translation",
      context: [],
    },
    data
  );
}

export function clearTranslationCache(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(KEYS.translationCache);
  } catch {
    // Never throw on cache clear failure.
  }
}

export function findLocalDeepAnalysis(
  text: string,
  sourceLanguage?: SourceLanguage | "auto"
): TranslationResult | null {
  const normalized = normalizeLookupText(text);
  if (!normalized) return null;

  const savedMatch = getSavedTexts().find(
    (t) =>
      normalizeLookupText(t.originalText) === normalized &&
      isLanguageCompatible(t.sourceLanguage, sourceLanguage) &&
      hasCompleteDeepAnalysis(t.result)
  );
  if (savedMatch) {
    return savedMatch.result;
  }

  const vocabMatch = getVocabulary().find(
    (v) =>
      normalizeLookupText(v.word) === normalized &&
      isLanguageCompatible(v.sourceLanguage, sourceLanguage) &&
      typeof v.explanation === "string" &&
      v.explanation.trim().length > 0 &&
      Array.isArray(v.meaning) &&
      v.meaning.some((m) => typeof m === "string" && m.trim().length > 0) &&
      !isSyntheticTranslationVocabStub(v)
  );
  if (!vocabMatch) return null;

  return {
    sourceLanguage: vocabMatch.sourceLanguage,
    word: vocabMatch.word,
    reading: vocabMatch.reading ?? null,
    partOfSpeech: vocabMatch.partOfSpeech ?? null,
    meaning: vocabMatch.meaning,
    explanation: vocabMatch.explanation,
    usageNote: vocabMatch.usageNote ?? null,
    kanjiBreakdown: vocabMatch.kanjiBreakdown,
    examples: vocabMatch.examples ?? [],
    relatedWords: vocabMatch.relatedWords ?? [],
    grammarPoints: vocabMatch.grammarPoints,
  };
}

// ---------- Vocabulary ----------

export function getVocabulary(): StoredVocabularyEntry[] {
  return read<StoredVocabularyEntry[]>(KEYS.vocabulary, []);
}

export function saveVocabulary(entry: StoredVocabularyEntry): StoredVocabularyEntry {
  const all = getVocabulary();
  const normalizedWord = normalizeLookupText(entry.word);
  const existingIndex = all.findIndex(
    (v) =>
      normalizeLookupText(v.word) === normalizedWord &&
      v.sourceLanguage === entry.sourceLanguage
  );

  if (existingIndex === -1) {
    write(KEYS.vocabulary, [entry, ...all]);
    return entry;
  }

  const existing = all[existingIndex];
  const incomingIsStub = isSyntheticTranslationVocabStub(entry);
  const existingIsStub = isSyntheticTranslationVocabStub(existing);
  const preferExistingAnalysis = incomingIsStub && !existingIsStub;

  const merged: StoredVocabularyEntry = {
    ...existing,
    ...entry,
    id: existing.id,
    reading: entry.reading ?? existing.reading ?? null,
    partOfSpeech: preferExistingAnalysis
      ? existing.partOfSpeech
      : entry.partOfSpeech ?? existing.partOfSpeech,
    meaning:
      preferExistingAnalysis || !entry.meaning || entry.meaning.length === 0
        ? existing.meaning
        : entry.meaning,
    explanation:
      preferExistingAnalysis || !entry.explanation?.trim()
        ? existing.explanation
        : entry.explanation,
    usageNote: preferExistingAnalysis
      ? existing.usageNote
      : entry.usageNote ?? existing.usageNote,
    kanjiBreakdown:
      preferExistingAnalysis || !entry.kanjiBreakdown || entry.kanjiBreakdown.length === 0
        ? existing.kanjiBreakdown
        : entry.kanjiBreakdown,
    examples:
      preferExistingAnalysis || !entry.examples || entry.examples.length === 0
        ? existing.examples
        : entry.examples,
    relatedWords:
      preferExistingAnalysis || !entry.relatedWords || entry.relatedWords.length === 0
        ? existing.relatedWords
        : entry.relatedWords,
    grammarPoints:
      preferExistingAnalysis || !entry.grammarPoints || entry.grammarPoints.length === 0
        ? existing.grammarPoints
        : entry.grammarPoints,
  };

  const remaining = all.filter((_, idx) => idx !== existingIndex);
  write(KEYS.vocabulary, [merged, ...remaining]);
  return merged;
}

export function updateVocabulary(id: string, patch: Partial<StoredVocabularyEntry>) {
  const all = getVocabulary().map((v) => (v.id === id ? { ...v, ...patch } : v));
  write(KEYS.vocabulary, all);
}

/** Deletes a vocabulary entry. Linked flashcards are kept but detached
 *  (vocabularyId set to null) so review history is never destroyed. */
export function deleteVocabulary(id: string) {
  const all = getVocabulary().filter((v) => v.id !== id);
  write(KEYS.vocabulary, all);

  const cards = getFlashcards().map((c) =>
    c.vocabularyId === id ? { ...c, vocabularyId: null } : c
  );
  write(KEYS.flashcards, cards);
}

// ---------- Saved Text ----------

export function getSavedTexts(): SavedTextEntry[] {
  return read<SavedTextEntry[]>(KEYS.savedText, []);
}

function mergeTranslationResultFillEmptyOnly(
  existing: TranslationResult,
  incoming: TranslationResult | null | undefined
): TranslationResult {
  if (!incoming) return existing;
  // Never overwrite an already-complete deep analysis.
  if (hasCompleteDeepAnalysis(existing)) {
    return existing;
  }
  const base: TranslationResult = existing;
  // If incoming provides a complete deep analysis while existing did not, fill it in
  // while preserving any non-empty existing reading/word fields.
  if (hasCompleteDeepAnalysis(incoming)) {
    return {
      ...incoming,
      word: base.word?.trim() ? base.word : incoming.word,
      reading: base.reading?.trim() ? base.reading : incoming.reading,
    };
  }
  const inc: TranslationResult = incoming;
  return {
    ...base,
    word: base.word?.trim() ? base.word : inc.word,
    reading: base.reading?.trim() ? base.reading : inc.reading,
    partOfSpeech: base.partOfSpeech?.trim()
      ? base.partOfSpeech
      : inc.partOfSpeech ?? base.partOfSpeech,
    meaning:
      Array.isArray(base.meaning) && base.meaning.some((m) => m.trim().length > 0)
        ? base.meaning
        : inc.meaning,
    explanation: base.explanation?.trim() ? base.explanation : inc.explanation,
    usageNote: base.usageNote?.trim()
      ? base.usageNote
      : inc.usageNote ?? base.usageNote,
    kanjiBreakdown:
      base.kanjiBreakdown && base.kanjiBreakdown.length > 0
        ? base.kanjiBreakdown
        : inc.kanjiBreakdown,
    relatedWords:
      base.relatedWords && base.relatedWords.length > 0
        ? base.relatedWords
        : inc.relatedWords,
    examples:
      base.examples && base.examples.length > 0 ? base.examples : inc.examples,
    grammarPoints:
      base.grammarPoints && base.grammarPoints.length > 0
        ? base.grammarPoints
        : inc.grammarPoints,
  };
}

export function saveSavedText(entry: SavedTextEntry): SaveSavedTextResult {
  const all = getSavedTexts();
  const normalizedTarget = normalizeLookupText(entry.originalText);
  const existingIndex = all.findIndex(
    (t) =>
      normalizeLookupText(t.originalText) === normalizedTarget &&
      t.sourceLanguage === entry.sourceLanguage
  );

  if (existingIndex >= 0) {
    const existing = all[existingIndex];
    const merged: SavedTextEntry = {
      ...existing,
      id: existing.id,
      originalText: existing.originalText,
      sourceLanguage: existing.sourceLanguage,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
      reading: existing.reading?.trim() ? existing.reading : entry.reading ?? existing.reading,
      translatedSummary: existing.translatedSummary?.trim()
        ? existing.translatedSummary
        : entry.translatedSummary,
      result: mergeTranslationResultFillEmptyOnly(existing.result, entry.result),
    };
    const next = all.map((t, idx) => (idx === existingIndex ? merged : t));
    write(KEYS.savedText, next);
    return { status: "updated", entry: merged };
  }

  write(KEYS.savedText, [entry, ...all]);
  return { status: "created", entry };
}

export function deleteSavedText(id: string) {
  write(
    KEYS.savedText,
    getSavedTexts().filter((t) => t.id !== id)
  );
}

export function updateSavedText(id: string, patch: Partial<SavedTextEntry>) {
  write(
    KEYS.savedText,
    getSavedTexts().map((t) => (t.id === id ? { ...t, ...patch } : t))
  );
}

// ---------- Flashcards ----------

export function getFlashcards(): FlashcardEntry[] {
  return read<FlashcardEntry[]>(KEYS.flashcards, []);
}

function isFlashcardReadingDuplicate(
  existingReading: string | null | undefined,
  incomingReading: string | null | undefined
): boolean {
  const normExisting = normalizeLookupText(existingReading ?? "");
  const normIncoming = normalizeLookupText(incomingReading ?? "");
  // If either reading is empty/null, treat as duplicate (UI can override via allowDuplicate).
  if (!normExisting || !normIncoming) return true;
  // When both readings are present, allow distinct homograph readings (e.g. 今日: きょう vs こんにち).
  return normExisting === normIncoming;
}

export function addFlashcard(
  entry: FlashcardEntry,
  options?: AddFlashcardOptions
): AddFlashcardResult {
  const all = getFlashcards();
  if (!options?.allowDuplicate) {
    const normalizedWord = normalizeLookupText(entry.word);
    const existing = all.find(
      (c) =>
        c.language === entry.language &&
        normalizeLookupText(c.word) === normalizedWord &&
        isFlashcardReadingDuplicate(c.reading, entry.reading)
    );
    if (existing) {
      return { duplicate: true, entry: existing };
    }
  }

  write(KEYS.flashcards, [entry, ...all]);
  return { duplicate: false, entry };
}

export function deleteFlashcard(id: string) {
  write(
    KEYS.flashcards,
    getFlashcards().filter((c) => c.id !== id)
  );
}

export function updateFlashcard(id: string, patch: Partial<FlashcardEntry>) {
  write(
    KEYS.flashcards,
    getFlashcards().map((c) => (c.id === id ? { ...c, ...patch } : c))
  );
}

// ---------- Settings ----------

export function getSettings(): AppSettings {
  return read<AppSettings>(KEYS.settings, DEFAULT_SETTINGS);
}

export function saveSettings(settings: AppSettings) {
  write(KEYS.settings, settings);
}

// ---------- Danger zone ----------

export function clearAllData() {
  if (!isBrowser()) return;
  window.localStorage.removeItem(KEYS.vocabulary);
  window.localStorage.removeItem(KEYS.savedText);
  window.localStorage.removeItem(KEYS.flashcards);
  window.localStorage.removeItem(KEYS.translationCache);
  // settings are intentionally preserved
}
