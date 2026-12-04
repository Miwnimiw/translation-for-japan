import type { TranslationData } from "./schemas";
import type { SavedTextEntry, SourceLanguage } from "./types";
import {
  type TranslationCacheEntry,
  type TranslationCacheKeyParams,
  normalizeCacheContext,
  normalizeLookupText,
} from "./translation-cache";

// Pure local lookup orchestration — zero imports from lib/storage.ts, no localStorage, no window.

export type LocalTranslationSource = "saved" | "cache";

export interface LocalTranslationLookupInput {
  params: TranslationCacheKeyParams;
  savedTexts: readonly SavedTextEntry[];
  getCached: (params: TranslationCacheKeyParams) => TranslationCacheEntry | null;
}

export interface LocalTranslationLookupHit {
  source: LocalTranslationSource;
  data: TranslationData;
}

function isLanguageMatch(
  entryLanguage: SourceLanguage,
  requestedLanguage: TranslationCacheKeyParams["sourceLanguage"]
): boolean {
  if (requestedLanguage === "auto") return true;
  return entryLanguage === requestedLanguage;
}

/**
 * Builds the cache-write key params from pre-request captured params and the
 * schema-validated API response:
 * - If `params.sourceLanguage === "auto"`, resolves to `response.sourceLanguage`
 *   so auto and explicit-language lookups share one canonical entry.
 * - If `params.sourceLanguage` is already explicit ("Japanese" | "English"),
 *   returns a shallow copy with `sourceLanguage` unchanged.
 * - Never mutates `params`.
 */
export function resolveCacheWriteParams(
  params: TranslationCacheKeyParams,
  response: Pick<TranslationData, "sourceLanguage">
): TranslationCacheKeyParams {
  if (params.sourceLanguage === "auto") {
    return {
      ...params,
      sourceLanguage: response.sourceLanguage,
    };
  }
  return { ...params };
}

/**
 * Resolves local translation hits in deterministic order:
 * 1. Saved Text library (only when task === "translation" and context is empty).
 * 2. Persistent translation cache via injected `getCached(params)` (probing Japanese -> English -> auto when sourceLanguage === "auto").
 * 3. Returns null when neither local source matches.
 */
export function resolveLocalTranslationLookup(
  input: LocalTranslationLookupInput
): LocalTranslationLookupHit | null {
  const { params, savedTexts, getCached } = input;
  const normalizedText = normalizeLookupText(params.text);
  if (!normalizedText) return null;

  const task = params.task ?? "translation";
  const normalizedContext = normalizeCacheContext(params.context);

  // 1. Saved Text lookup (only for context-free translation requests)
  if (task === "translation" && normalizedContext.length === 0) {
    const savedMatch = savedTexts.find(
      (entry) =>
        normalizeLookupText(entry.originalText) === normalizedText &&
        typeof entry.translatedSummary === "string" &&
        entry.translatedSummary.trim().length > 0 &&
        isLanguageMatch(entry.sourceLanguage, params.sourceLanguage)
    );
    if (savedMatch) {
      return {
        source: "saved",
        data: {
          originalText: savedMatch.originalText,
          reading: savedMatch.reading ?? savedMatch.result?.reading ?? null,
          translatedText: savedMatch.translatedSummary,
          sourceLanguage: savedMatch.sourceLanguage,
          targetLanguage: "Thai",
        },
      };
    }
  }

  // 2. Translation cache lookup (with full params including context; probe resolved languages first, "auto" last)
  const candidateLanguages: Array<TranslationCacheKeyParams["sourceLanguage"]> =
    params.sourceLanguage === "auto"
      ? ["Japanese", "English", "auto"]
      : [params.sourceLanguage];

  for (const candidateLang of candidateLanguages) {
    const hit = getCached({
      ...params,
      sourceLanguage: candidateLang,
    });
    if (hit) {
      return {
        source: "cache",
        data: hit.translation,
      };
    }
  }

  return null;
}
