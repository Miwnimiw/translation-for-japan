import type { TranslationData } from "./schemas";
import type { SavedTextEntry, SourceLanguage } from "./types";
import type { DictionaryHitMeta, DictionaryLookupHit } from "./dictionary-types";
import {
  isDictionaryEligibleInput,
  mapDictionaryHitToTranslationData,
} from "./dictionary-core";
import {
  type TranslationCacheEntry,
  type TranslationCacheKeyParams,
  normalizeCacheContext,
  normalizeLookupText,
} from "./translation-cache";

// Pure local lookup orchestration — zero imports from lib/storage.ts or lib/dictionary-db.ts,
// no localStorage, no IndexedDB, no window.

export type LocalTranslationSource = "saved" | "cache" | "dictionary";

export interface LocalTranslationLookupInput {
  params: TranslationCacheKeyParams;
  savedTexts: readonly SavedTextEntry[];
  getCached: (params: TranslationCacheKeyParams) => TranslationCacheEntry | null;
}

export interface LocalTranslationLookupAsyncInput {
  params: TranslationCacheKeyParams;
  savedTexts: readonly SavedTextEntry[];
  getCachedAsync: (params: TranslationCacheKeyParams) => Promise<TranslationCacheEntry | null>;
  lookupDictionaryAsync?: (
    params: TranslationCacheKeyParams
  ) => Promise<DictionaryLookupHit | null>;
}

export interface LocalTranslationLookupHit {
  source: LocalTranslationSource;
  data: TranslationData;
  dictionaryMeta?: DictionaryHitMeta;
}

export interface LocalSourceLookupPolicy {
  /** True when ALL local sources (Saved Text, Cache v2, Local Dictionary) must be skipped (forceRefresh). */
  skipAllLocalSources: boolean;
  /** True when context-free local sources (Saved Text, Local Dictionary) must be skipped (forceRefresh or non-empty context). */
  skipContextFreeSources: boolean;
}

/**
 * Pure decision helper shared by `/translation` and `/ocr` for skipping local lookup sources:
 * - `forceRefresh === true`: skips ALL local sources so explicit AI refresh always calls Gemini.
 * - Non-empty normalized `context`: skips context-free local sources (Saved Text and Local Dictionary)
 *   while preserving context-keyed Cache v2 lookups when `forceRefresh` is false.
 */
export function getLocalSourceLookupPolicy(input: {
  forceRefresh?: boolean;
  context?: readonly string[];
}): LocalSourceLookupPolicy {
  const skipAllLocalSources = Boolean(input.forceRefresh);
  const hasContext = normalizeCacheContext(input.context).length > 0;
  return {
    skipAllLocalSources,
    skipContextFreeSources: skipAllLocalSources || hasContext,
  };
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
  const { skipContextFreeSources } = getLocalSourceLookupPolicy({ context: params.context });

  // 1. Saved Text lookup (only for context-free translation requests)
  if (task === "translation" && !skipContextFreeSources) {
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

/**
 * Async counterpart of `resolveLocalTranslationLookup` for IndexedDB-backed cache (v2)
 * and optional Local Dictionary lookup.
 * Deterministic priority order:
 * 1. Saved Text library (only when task === "translation" and context is empty).
 * 2. Persistent translation cache via injected `getCachedAsync(params)` (Japanese -> English -> auto).
 * 3. Local Dictionary via optional injected `lookupDictionaryAsync(params)` (only when
 *    task === "translation", context is empty, and `isDictionaryEligibleInput(params)` is true).
 * 4. Safe-default: any async store, dictionary, or mapper error resolves to a MISS (null).
 */
export async function resolveLocalTranslationLookupAsync(
  input: LocalTranslationLookupAsyncInput
): Promise<LocalTranslationLookupHit | null> {
  const { params, savedTexts, getCachedAsync, lookupDictionaryAsync } = input;
  const normalizedText = normalizeLookupText(params.text);
  if (!normalizedText) return null;

  const task = params.task ?? "translation";
  const { skipContextFreeSources } = getLocalSourceLookupPolicy({ context: params.context });

  // 1. Saved Text lookup (only for context-free translation requests)
  if (task === "translation" && !skipContextFreeSources) {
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

  // 2. Async translation cache lookup (probe resolved languages first, "auto" last)
  const candidateLanguages: Array<TranslationCacheKeyParams["sourceLanguage"]> =
    params.sourceLanguage === "auto"
      ? ["Japanese", "English", "auto"]
      : [params.sourceLanguage];

  for (const candidateLang of candidateLanguages) {
    try {
      const hit = await getCachedAsync({
        ...params,
        sourceLanguage: candidateLang,
      });
      if (hit) {
        return {
          source: "cache",
          data: hit.translation,
        };
      }
    } catch {
      // Safe-default: treat cache backend errors as a MISS, never fail translation.
    }
  }

  // 3. Optional Local Dictionary lookup (context-free eligible single words/short lexical items only)
  if (
    typeof lookupDictionaryAsync === "function" &&
    task === "translation" &&
    !skipContextFreeSources &&
    isDictionaryEligibleInput(params)
  ) {
    try {
      const dictHit = await lookupDictionaryAsync(params);
      if (dictHit && dictHit.entry && dictHit.meta) {
        const mapped = mapDictionaryHitToTranslationData(dictHit, params.text);
        if (
          mapped &&
          mapped.data &&
          typeof mapped.data.translatedText === "string" &&
          mapped.data.translatedText.trim().length > 0 &&
          (mapped.data.sourceLanguage === "Japanese" ||
            mapped.data.sourceLanguage === "English") &&
          mapped.data.targetLanguage === "Thai"
        ) {
          return {
            source: "dictionary",
            data: mapped.data,
            dictionaryMeta: mapped.meta,
          };
        }
      }
    } catch {
      // Safe-default: dictionary errors or malformed hits resolve to MISS -> Gemini API.
    }
  }

  return null;
}
