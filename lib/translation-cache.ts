import type {
  SourceLanguageChoiceType,
  TargetLanguageType,
  TranslationData,
  TranslationTaskType,
} from "./schemas";

// Pure translation cache helpers — never touch localStorage or window directly
// so they can be unit-tested cleanly in Node.

export const TRANSLATION_CACHE_MAX_ENTRIES = 500;
export const TRANSLATION_CACHE_MAX_TEXT_LENGTH = 2000;

// Bump this constant whenever translation/vocabulary prompts or schemas in lib/gemini.ts change.
export const TRANSLATION_CACHE_PROMPT_VERSION = "v1";

export type CachedTranslationValue = TranslationData;

export interface TranslationCacheKeyParams {
  text: string;
  sourceLanguage: SourceLanguageChoiceType;
  targetLanguage?: TargetLanguageType;
  task?: TranslationTaskType;
  context?: readonly string[];
  model?: string;
  promptVersion?: string;
}

export interface TranslationCacheEntry {
  key: string;
  text: string;
  translation: CachedTranslationValue;
  sourceLanguage: SourceLanguageChoiceType;
  targetLanguage: TargetLanguageType;
  task: TranslationTaskType;
  context: string[];
  model: string;
  promptVersion: string;
  createdAt: number;
  lastUsedAt: number;
}

/**
 * Normalizes lookup text using NFKC + newline/whitespace collapse + trim.
 * Preserves Latin case (e.g. "US" vs "us") and never folds Japanese small/large kana
 * (きよう ≠ きょう, つ ≠ っ, ひよう ≠ ひょう).
 */
export function normalizeLookupText(text: string): string {
  if (!text) return "";
  return text
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

export function normalizeCacheContext(context?: readonly string[]): string[] {
  if (!Array.isArray(context) || context.length === 0) return [];
  const normalized: string[] = [];
  for (const item of context) {
    if (typeof item !== "string") continue;
    const clean = normalizeLookupText(item);
    if (clean) normalized.push(clean);
  }
  return normalized;
}

export interface NormalizedTranslationCacheParams {
  normalizedText: string;
  sourceLanguage: SourceLanguageChoiceType;
  targetLanguage: TargetLanguageType;
  task: TranslationTaskType;
  context: string[];
  model: string;
  promptVersion: string;
}

export function normalizeTranslationCacheParams(
  params: TranslationCacheKeyParams
): NormalizedTranslationCacheParams {
  return {
    normalizedText: normalizeLookupText(params.text),
    sourceLanguage: params.sourceLanguage,
    targetLanguage: params.targetLanguage ?? "Thai",
    task: params.task ?? "translation",
    context: normalizeCacheContext(params.context),
    model: typeof params.model === "string" ? params.model.trim() : "",
    promptVersion:
      typeof params.promptVersion === "string" && params.promptVersion.trim().length > 0
        ? params.promptVersion.trim()
        : TRANSLATION_CACHE_PROMPT_VERSION,
  };
}

/**
 * Builds a collision-proof JSON-tuple cache key covering every variable that can change
 * translation output: [normalizedText, sourceLanguage, targetLanguage, task, normalizedContext, model, promptVersion].
 */
export function buildTranslationCacheKey(params: TranslationCacheKeyParams): string {
  const n = normalizeTranslationCacheParams(params);
  return JSON.stringify([
    n.normalizedText,
    n.sourceLanguage,
    n.targetLanguage,
    n.task,
    n.context,
    n.model,
    n.promptVersion,
  ]);
}

/**
 * Pure LRU touch: finds `key` in `entries`, updates `lastUsedAt`, and moves it to the end (MRU).
 */
export function lruTouch(
  entries: readonly TranslationCacheEntry[],
  key: string,
  nowMs: number = Date.now()
): { entries: TranslationCacheEntry[]; hit: TranslationCacheEntry | null } {
  const idx = entries.findIndex((e) => e.key === key);
  if (idx === -1) {
    return { entries: [...entries], hit: null };
  }
  const hit: TranslationCacheEntry = {
    ...entries[idx],
    lastUsedAt: nowMs,
  };
  const next = [...entries.slice(0, idx), ...entries.slice(idx + 1), hit];
  return { entries: next, hit };
}

/**
 * Pure LRU insert: overwrites any existing entry with the same key, appends the new entry
 * at the end (MRU), and evicts the oldest entries from the front if over `maxEntries`.
 */
export function lruInsert(
  entries: readonly TranslationCacheEntry[],
  entry: TranslationCacheEntry,
  maxEntries: number = TRANSLATION_CACHE_MAX_ENTRIES
): TranslationCacheEntry[] {
  const limit = Math.max(0, Math.floor(maxEntries));
  if (limit === 0) return [];
  const filtered = entries.filter((e) => e.key !== entry.key);
  const combined = [...filtered, entry];
  if (combined.length <= limit) return combined;
  return combined.slice(combined.length - limit);
}

function isValidSourceLanguageChoice(v: unknown): v is SourceLanguageChoiceType {
  return v === "Japanese" || v === "English" || v === "auto";
}

function isValidTranslationData(raw: unknown): raw is CachedTranslationValue {
  if (typeof raw !== "object" || raw === null) return false;
  const d = raw as Partial<TranslationData>;
  return (
    typeof d.originalText === "string" &&
    typeof d.translatedText === "string" &&
    d.translatedText.trim().length > 0 &&
    (d.sourceLanguage === "Japanese" || d.sourceLanguage === "English") &&
    d.targetLanguage === "Thai"
  );
}

/**
 * Validates stored cache entry shape. Silently filters out legacy-shape or corrupt records.
 */
export function isValidTranslationCacheEntry(raw: unknown): raw is TranslationCacheEntry {
  if (typeof raw !== "object" || raw === null) return false;
  const e = raw as Partial<TranslationCacheEntry>;
  return (
    typeof e.key === "string" &&
    e.key.length > 0 &&
    typeof e.text === "string" &&
    e.text.length > 0 &&
    isValidTranslationData(e.translation) &&
    isValidSourceLanguageChoice(e.sourceLanguage) &&
    e.targetLanguage === "Thai" &&
    (e.task === "translation" || e.task === "vocabulary") &&
    Array.isArray(e.context) &&
    e.context.every((item) => typeof item === "string") &&
    typeof e.model === "string" &&
    typeof e.promptVersion === "string" &&
    e.promptVersion.length > 0 &&
    typeof e.createdAt === "number" &&
    Number.isFinite(e.createdAt) &&
    typeof e.lastUsedAt === "number" &&
    Number.isFinite(e.lastUsedAt)
  );
}
