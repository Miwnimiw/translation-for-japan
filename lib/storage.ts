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

export type StoredVocabularyEntry = VocabularyEntry & {
  kanjiBreakdown?: KanjiBreakdown[];
};

const KEYS = {
  vocabulary: "kotoba.vocabulary.v1",
  savedText: "kotoba.savedText.v1",
  flashcards: "kotoba.flashcards.v1",
  settings: "kotoba.settings.v1",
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

export function normalizeLookupText(text: string): string {
  if (!text) return "";
  return text
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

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

  if (!entry) return null;

  return {
    originalText: entry.originalText,
    reading: entry.reading ?? entry.result?.reading ?? null,
    translatedText: entry.translatedSummary,
    sourceLanguage: entry.sourceLanguage,
    targetLanguage: "Thai",
  };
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

export function saveSavedText(entry: SavedTextEntry) {
  const all = getSavedTexts();
  write(KEYS.savedText, [entry, ...all]);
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

export function addFlashcard(entry: FlashcardEntry) {
  const all = getFlashcards();
  write(KEYS.flashcards, [entry, ...all]);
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
  // settings are intentionally preserved
}
