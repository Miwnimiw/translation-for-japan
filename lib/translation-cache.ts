import type {
  SourceLanguageChoiceType,
  TargetLanguageType,
  TranslationData,
  TranslationTaskType,
} from "./schemas";

// Pure translation cache helpers — never touch localStorage or window directly
// so they can be unit-tested cleanly in Node.

export const TRANSLATION_CACHE_MAX_ENTRIES = 500;
export const TRANSLATION_CACHE_DB_DEFAULT_MAX_ENTRIES = 5000;
export const TRANSLATION_CACHE_ALLOWED_MAX_ENTRIES = [1000, 5000, 10000] as const;
export const TRANSLATION_CACHE_ALLOWED_TTL_DAYS = [0, 30, 90] as const;
export const TRANSLATION_CACHE_MAX_TEXT_LENGTH = 2000;

export const TRANSLATION_CACHE_EXPORT_FORMAT = "kotoba-translation-cache" as const;
export const TRANSLATION_CACHE_EXPORT_VERSION = 1 as const;
export const TRANSLATION_CACHE_MAX_IMPORT_BYTES = 25 * 1024 * 1024;
export const TRANSLATION_CACHE_MAX_IMPORT_ENTRIES = 10000;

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
  hitCount?: number;
  approxBytes?: number;
}

export interface TranslationCacheConfig {
  maxEntries: (typeof TRANSLATION_CACHE_ALLOWED_MAX_ENTRIES)[number];
  ttlDays: (typeof TRANSLATION_CACHE_ALLOWED_TTL_DAYS)[number];
}

export const DEFAULT_TRANSLATION_CACHE_CONFIG: TranslationCacheConfig = {
  maxEntries: TRANSLATION_CACHE_DB_DEFAULT_MAX_ENTRIES,
  ttlDays: 0,
};

export interface TranslationCacheStats {
  entryCount: number;
  approxBytes: number;
  totalHits: number;
  lastHitAt: number | null;
  storageBackend: "indexeddb" | "localstorage";
  maxEntries: TranslationCacheConfig["maxEntries"];
  ttlDays: TranslationCacheConfig["ttlDays"];
}

export interface TranslationCacheExportPayload {
  format: typeof TRANSLATION_CACHE_EXPORT_FORMAT;
  version: typeof TRANSLATION_CACHE_EXPORT_VERSION;
  exportedAt: number;
  entryCount: number;
  entries: TranslationCacheEntry[];
}

export interface TranslationCacheListQuery {
  search?: string;
  sourceLanguage?: "all" | SourceLanguageChoiceType;
  task?: "all" | TranslationTaskType;
  page?: number;
  pageSize?: number;
}

export interface TranslationCacheListPage {
  items: TranslationCacheEntry[];
  totalMatched: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type TranslationCacheImportParseResult =
  | {
      ok: true;
      entries: TranslationCacheEntry[];
      skippedCount: number;
    }
  | {
      ok: false;
      error: string;
    };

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
    Number.isFinite(e.lastUsedAt) &&
    (e.hitCount === undefined ||
      (typeof e.hitCount === "number" && Number.isFinite(e.hitCount) && e.hitCount >= 0)) &&
    (e.approxBytes === undefined ||
      (typeof e.approxBytes === "number" && Number.isFinite(e.approxBytes) && e.approxBytes >= 0))
  );
}

const MS_PER_DAY = 86_400_000;

/**
 * Pure UTF-8 byte length estimator (works identically in Browser, Electron, and Node vm).
 */
export function estimateUtf8Bytes(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function estimateTranslationCacheEntryBytes(entry: TranslationCacheEntry): number {
  try {
    return estimateUtf8Bytes(JSON.stringify(entry));
  } catch {
    return 0;
  }
}

export function normalizeTranslationCacheConfig(raw: unknown): TranslationCacheConfig {
  if (typeof raw !== "object" || raw === null) {
    return { ...DEFAULT_TRANSLATION_CACHE_CONFIG };
  }
  const obj = raw as Partial<TranslationCacheConfig>;
  const maxEntries = TRANSLATION_CACHE_ALLOWED_MAX_ENTRIES.includes(
    obj.maxEntries as TranslationCacheConfig["maxEntries"]
  )
    ? (obj.maxEntries as TranslationCacheConfig["maxEntries"])
    : DEFAULT_TRANSLATION_CACHE_CONFIG.maxEntries;

  const ttlDays = TRANSLATION_CACHE_ALLOWED_TTL_DAYS.includes(
    obj.ttlDays as TranslationCacheConfig["ttlDays"]
  )
    ? (obj.ttlDays as TranslationCacheConfig["ttlDays"])
    : DEFAULT_TRANSLATION_CACHE_CONFIG.ttlDays;

  return { maxEntries, ttlDays };
}

/**
 * Returns true if the cache entry is older than `ttlDays` (anchored on `createdAt`).
 * When `ttlDays <= 0`, entries never expire.
 */
export function isTranslationCacheEntryExpired(
  entry: Pick<TranslationCacheEntry, "createdAt">,
  ttlDays: number,
  nowMs: number = Date.now()
): boolean {
  if (!Number.isFinite(ttlDays) || ttlDays <= 0) return false;
  if (!Number.isFinite(entry.createdAt)) return true;
  return nowMs - entry.createdAt >= ttlDays * MS_PER_DAY;
}

/**
 * Normalizes a valid entry for v2 storage (ensuring finite hitCount and approxBytes).
 */
export function normalizeV2CacheEntry(entry: TranslationCacheEntry): TranslationCacheEntry {
  const hitCount =
    typeof entry.hitCount === "number" && Number.isFinite(entry.hitCount) && entry.hitCount >= 0
      ? Math.floor(entry.hitCount)
      : 0;
  const base: TranslationCacheEntry = {
    ...entry,
    hitCount,
  };
  const approxBytes =
    typeof entry.approxBytes === "number" &&
    Number.isFinite(entry.approxBytes) &&
    entry.approxBytes > 0
      ? Math.floor(entry.approxBytes)
      : estimateTranslationCacheEntryBytes(base);
  return {
    ...base,
    approxBytes,
  };
}

export function buildTranslationCacheExportPayload(
  entries: readonly TranslationCacheEntry[],
  nowMs: number = Date.now()
): TranslationCacheExportPayload {
  const cleanEntries = entries
    .filter(isValidTranslationCacheEntry)
    .map((entry) => normalizeV2CacheEntry(entry));
  return {
    format: TRANSLATION_CACHE_EXPORT_FORMAT,
    version: TRANSLATION_CACHE_EXPORT_VERSION,
    exportedAt: nowMs,
    entryCount: cleanEntries.length,
    entries: cleanEntries,
  };
}

/**
 * Validates and sanitizes an imported translation cache payload.
 * Recomputes canonical cache keys to prevent key poisoning and deduplicates by key
 * (keeping the entry with newer `createdAt`).
 */
export function parseTranslationCacheImportPayload(raw: unknown): TranslationCacheImportParseResult {
  if (typeof raw !== "object" || raw === null) {
    return { ok: false, error: "รูปแบบไฟล์ไม่ถูกต้อง (ไม่ใช่ JSON object)" };
  }
  const obj = raw as Partial<TranslationCacheExportPayload>;
  if (obj.format !== TRANSLATION_CACHE_EXPORT_FORMAT) {
    return { ok: false, error: "ไฟล์นี้ไม่ใช่ไฟล์สำรองแคชคำแปลของ Kotoba" };
  }
  if (obj.version !== TRANSLATION_CACHE_EXPORT_VERSION) {
    return { ok: false, error: "เวอร์ชันไฟล์สำรองแคชคำแปลไม่รองรับ" };
  }
  if (!Array.isArray(obj.entries)) {
    return { ok: false, error: "ไม่พบรายการแคชในไฟล์สำรอง" };
  }
  if (obj.entries.length > TRANSLATION_CACHE_MAX_IMPORT_ENTRIES) {
    return {
      ok: false,
      error: `ไฟล์สำรองมีจำนวนรายการเกินขีดจำกัด (${TRANSLATION_CACHE_MAX_IMPORT_ENTRIES.toLocaleString()} รายการ)`,
    };
  }

  const deduped = new Map<string, TranslationCacheEntry>();
  let skippedCount = 0;

  for (const item of obj.entries) {
    if (!isValidTranslationCacheEntry(item)) {
      skippedCount += 1;
      continue;
    }
    if (item.text.length > TRANSLATION_CACHE_MAX_TEXT_LENGTH) {
      skippedCount += 1;
      continue;
    }
    const normalizedParams = normalizeTranslationCacheParams({
      text: item.text,
      sourceLanguage: item.sourceLanguage,
      targetLanguage: item.targetLanguage,
      task: item.task,
      context: item.context,
      model: item.model,
      promptVersion: item.promptVersion,
    });
    if (!normalizedParams.normalizedText) {
      skippedCount += 1;
      continue;
    }

    const canonicalKey = buildTranslationCacheKey({
      text: item.text,
      sourceLanguage: normalizedParams.sourceLanguage,
      targetLanguage: normalizedParams.targetLanguage,
      task: normalizedParams.task,
      context: normalizedParams.context,
      model: normalizedParams.model,
      promptVersion: normalizedParams.promptVersion,
    });

    const sanitized = normalizeV2CacheEntry({
      ...item,
      key: canonicalKey,
      sourceLanguage: normalizedParams.sourceLanguage,
      targetLanguage: normalizedParams.targetLanguage,
      task: normalizedParams.task,
      context: normalizedParams.context,
      model: normalizedParams.model,
      promptVersion: normalizedParams.promptVersion,
    });

    const prev = deduped.get(canonicalKey);
    if (!prev) {
      deduped.set(canonicalKey, sanitized);
    } else if (
      sanitized.createdAt > prev.createdAt ||
      (sanitized.createdAt === prev.createdAt && sanitized.lastUsedAt > prev.lastUsedAt)
    ) {
      deduped.set(canonicalKey, {
        ...sanitized,
        hitCount: Math.max(prev.hitCount ?? 0, sanitized.hitCount ?? 0),
      });
    }
  }

  return {
    ok: true,
    entries: Array.from(deduped.values()),
    skippedCount,
  };
}

/**
 * Pure merge helper: merges incoming cache entries into existing ones.
 * - New keys are added.
 * - Existing keys are updated only when `incoming.createdAt > existing.createdAt`.
 * - `hitCount` uses `Math.max` so re-importing the same backup is idempotent.
 * - Enforces `maxEntries` via LRU eviction (oldest `lastUsedAt` dropped first).
 */
export function mergeTranslationCacheEntries(
  existing: readonly TranslationCacheEntry[],
  incoming: readonly TranslationCacheEntry[],
  maxEntries: number = TRANSLATION_CACHE_DB_DEFAULT_MAX_ENTRIES
): {
  entries: TranslationCacheEntry[];
  added: number;
  updated: number;
  keptExisting: number;
} {
  const byKey = new Map<string, TranslationCacheEntry>();
  for (const e of existing) {
    if (isValidTranslationCacheEntry(e)) {
      byKey.set(e.key, normalizeV2CacheEntry(e));
    }
  }

  let added = 0;
  let updated = 0;
  let keptExisting = 0;

  for (const rawInc of incoming) {
    if (!isValidTranslationCacheEntry(rawInc)) continue;
    const inc = normalizeV2CacheEntry(rawInc);
    const prev = byKey.get(inc.key);
    if (!prev) {
      byKey.set(inc.key, inc);
      added += 1;
      continue;
    }

    const mergedHits = Math.max(prev.hitCount ?? 0, inc.hitCount ?? 0);
    if (inc.createdAt > prev.createdAt) {
      byKey.set(
        inc.key,
        normalizeV2CacheEntry({
          ...inc,
          lastUsedAt: Math.max(prev.lastUsedAt, inc.lastUsedAt),
          hitCount: mergedHits,
        })
      );
      updated += 1;
    } else {
      byKey.set(
        inc.key,
        normalizeV2CacheEntry({
          ...prev,
          lastUsedAt: Math.max(prev.lastUsedAt, inc.lastUsedAt),
          hitCount: mergedHits,
        })
      );
      keptExisting += 1;
    }
  }

  const limit = Math.max(0, Math.floor(maxEntries));
  const sortedAsc = Array.from(byKey.values()).sort((a, b) => a.lastUsedAt - b.lastUsedAt);
  const trimmed =
    limit === 0
      ? []
      : sortedAsc.length > limit
        ? sortedAsc.slice(sortedAsc.length - limit)
        : sortedAsc;

  return {
    entries: trimmed,
    added,
    updated,
    keptExisting,
  };
}

export function filterAndPaginateCacheEntries(
  entries: readonly TranslationCacheEntry[],
  query: TranslationCacheListQuery = {}
): TranslationCacheListPage {
  const searchLower = (query.search ?? "").trim().toLowerCase();
  const langFilter = query.sourceLanguage ?? "all";
  const taskFilter = query.task ?? "all";
  const pageSize = Math.max(1, Math.min(100, Math.floor(query.pageSize ?? 25)));

  const matched = entries.filter((entry) => {
    if (langFilter !== "all" && entry.sourceLanguage !== langFilter) return false;
    if (taskFilter !== "all" && entry.task !== taskFilter) return false;
    if (searchLower) {
      const hay = `${entry.text}\n${entry.translation.translatedText}\n${entry.translation.reading ?? ""}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });

  matched.sort((a, b) => b.lastUsedAt - a.lastUsedAt);

  const totalMatched = matched.length;
  const totalPages = Math.max(1, Math.ceil(totalMatched / pageSize));
  const page = Math.max(1, Math.min(totalPages, Math.floor(query.page ?? 1)));
  const start = (page - 1) * pageSize;

  return {
    items: matched.slice(start, start + pageSize),
    totalMatched,
    page,
    pageSize,
    totalPages,
  };
}
