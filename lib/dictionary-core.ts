import type { TranslationData } from "./schemas";
import {
  type TranslationCacheKeyParams,
  estimateUtf8Bytes,
  normalizeCacheContext,
  normalizeLookupText,
} from "./translation-cache";
import type {
  DictionaryAlternateMatch,
  DictionaryEntry,
  DictionaryEntryReviewStatus,
  DictionaryExample,
  DictionaryHitMeta,
  DictionaryJlptLevel,
  DictionaryLookupHit,
  DictionaryMatchType,
  DictionaryPackEntryInput,
  DictionaryPackFile,
  DictionaryPackLanguageScope,
  DictionaryPackMeta,
  DictionaryPackReviewStatus,
  DictionaryRequiredPos,
  DictionarySourceLanguage,
} from "./dictionary-types";

// Pure Local Dictionary core — zero DOM, zero IndexedDB, zero network.

export const DICTIONARY_PACK_FORMAT = "kotoba-dictionary-pack" as const;
export const DICTIONARY_PACK_VERSION = 1 as const;
export const DICTIONARY_MAX_PACK_IMPORT_BYTES = 25 * 1024 * 1024;
export const DICTIONARY_MAX_PACK_ENTRIES = 50_000;
export const DICTIONARY_IMPORT_CHUNK_SIZE = 250;
export const DICTIONARY_BUILTIN_DEFAULT_PRIORITY = 0;
export const DICTIONARY_IMPORTED_DEFAULT_PRIORITY = 100;
export const DICTIONARY_MAX_PARSE_ERRORS = 20;

export const DICTIONARY_MAX_JP_LENGTH = 20;
export const DICTIONARY_MAX_EN_TOKENS = 3;
export const DICTIONARY_MAX_EN_LENGTH = 40;
export const DICTIONARY_MAX_HOMOPHONE_HEADWORDS = 3;

const FORBIDDEN_PUNCTUATION_RE = /[。！？、.!?;:「」『』"()\[\]{}（）【】《》〈〉—–…]/;
const JP_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\u3005\u30FC]/;
const KANA_ONLY_RE = /^[\u3040-\u309F\u30A0-\u30FF\u30FC]+$/;
const JP_ALLOWED_ONLY_RE = /^[\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\u3005\u30FC\u30F6\u30F5\u3006]+$/;
const LATIN_CHAR_RE = /[A-Za-z]/;
const EN_TOKEN_RE = /^[A-Za-z][A-Za-z'-]*$/;

const VALID_JLPT_LEVELS = new Set<DictionaryJlptLevel>(["N5", "N4", "N3", "N2", "N1"]);

/**
 * Determines whether a translation lookup request is eligible to query the Local Dictionary.
 * Hard rules (Safe-Default):
 * - task must be "translation" (or omitted) and context must be empty.
 * - No newlines and no sentence/clause punctuation.
 * - JP: 1–20 chars, Japanese script only, no ASCII/whitespace spaces.
 * - EN: 1–3 space-separated tokens, total length <= 40, each matching `[A-Za-z][A-Za-z'-]*`.
 * - Mixed JP+EN, pure numbers, and pure symbols are rejected.
 */
export function isDictionaryEligibleInput(
  params: Pick<TranslationCacheKeyParams, "text" | "sourceLanguage" | "task" | "context">
): boolean {
  if (!params || typeof params.text !== "string") return false;
  if ((params.task ?? "translation") !== "translation") return false;
  if (normalizeCacheContext(params.context).length > 0) return false;

  const normalized = normalizeLookupText(params.text);
  if (!normalized) return false;
  if (normalized.includes("\n")) return false;
  if (FORBIDDEN_PUNCTUATION_RE.test(normalized)) return false;

  const hasJp = JP_CHAR_RE.test(normalized);
  const hasLatin = LATIN_CHAR_RE.test(normalized);

  // Reject pure numbers/symbols or mixed Japanese + Latin scripts.
  if (!hasJp && !hasLatin) return false;
  if (hasJp && hasLatin) return false;

  if (hasJp) {
    if (params.sourceLanguage === "English") return false;
    if (/\s/.test(normalized)) return false;
    if (normalized.length < 1 || normalized.length > DICTIONARY_MAX_JP_LENGTH) return false;
    return JP_ALLOWED_ONLY_RE.test(normalized);
  }

  // English / Latin script
  if (params.sourceLanguage === "Japanese") return false;
  if (normalized.length < 1 || normalized.length > DICTIONARY_MAX_EN_LENGTH) return false;
  const tokens = normalized.split(" ");
  if (tokens.length < 1 || tokens.length > DICTIONARY_MAX_EN_TOKENS) return false;
  return tokens.every((tok) => EN_TOKEN_RE.test(tok));
}

// ─── POS Compatibility Guard (Amendment C) ────────────────────────────────────

function extractCanonicalPosTags(
  entry: Pick<DictionaryEntry, "partOfSpeech" | "posTags">
): Set<string> {
  const tags = new Set<string>();
  if (Array.isArray(entry.posTags)) {
    for (const raw of entry.posTags) {
      if (typeof raw === "string" && raw.trim()) {
        tags.add(raw.trim().toLowerCase());
      }
    }
  }

  const pos = (entry.partOfSpeech ?? "").toLowerCase();
  if (!pos) return tags;

  if (/\bv1\b|ichidan|กลุ่ม\s*2|กลุ่มสอง|ru-verb/.test(pos)) tags.add("v1");
  if (/\bv5\b|godan|กลุ่ม\s*1|กลุ่มหนึ่ง|u-verb/.test(pos)) tags.add("v5");
  for (const specific of ["v5u", "v5k", "v5g", "v5s", "v5t", "v5n", "v5b", "v5m", "v5r"]) {
    if (pos.includes(specific)) {
      tags.add(specific);
      tags.add("v5");
    }
  }
  if (/\bvk\b|kuru|กลุ่ม\s*3.*来る|กริยาพิเศษ.*来る/.test(pos)) tags.add("vk");
  if (/\bvs\b|suru|する|กลุ่ม\s*3/.test(pos)) tags.add("vs");
  if (/adj-i|i-adj|คุณศัพท์\s*-?i|คุณศัพท์อิ/.test(pos)) tags.add("adj-i");
  if (/adj-na|na-adj|คุณศัพท์\s*-?na|คุณศัพท์นะ/.test(pos)) tags.add("adj-na");

  // English POS detection
  if (/\bverb\b|คำกริยา|กริยา/.test(pos)) tags.add("verb");
  if (/\bnoun\b|คำนาม/.test(pos)) tags.add("noun");
  if (/\badj\b|\badjective\b|คำคุณศัพท์/.test(pos)) tags.add("adj");
  if (/\badv\b|\badverb\b|คำกริยาวิเศษณ์/.test(pos)) tags.add("adv");

  return tags;
}

/**
 * Verifies that a dictionary entry's POS is compatible with a morphology rule's `requiredPos`.
 * - "any" (exact/reading match at depth 0) always returns true.
 * - Specific godan tags (e.g. "v5k") accept either the exact tag "v5k" or general "v5"
 *   (rejecting "v1", "noun", "adj-i", or a mismatched specific godan tag like "v5m").
 * - Missing/unrecognizable POS is rejected whenever `requiredPos !== "any"` (safe-default).
 */
export function isDictionaryPosCompatible(
  entry: Pick<DictionaryEntry, "partOfSpeech" | "posTags">,
  requiredPos: DictionaryRequiredPos
): boolean {
  if (requiredPos === "any") return true;

  const tags = extractCanonicalPosTags(entry);
  if (tags.size === 0) return false;

  if (requiredPos === "v5") {
    for (const tag of tags) {
      if (tag === "v5" || tag.startsWith("v5")) return true;
    }
    return false;
  }

  if (requiredPos.startsWith("v5") && requiredPos.length === 3) {
    if (tags.has(requiredPos)) return true;
    // Allow general "v5" only if the entry does not declare a conflicting specific v5* tag.
    if (tags.has("v5")) {
      for (const tag of tags) {
        if (tag.startsWith("v5") && tag.length === 3 && tag !== requiredPos) {
          return false;
        }
      }
      return true;
    }
    return false;
  }

  if (requiredPos === "noun-or-verb") {
    return tags.has("noun") || tags.has("verb");
  }

  return tags.has(requiredPos);
}

// ─── Strict Dictionary Pack Validator ─────────────────────────────────────────

export type DictionaryPackParseResult =
  | {
      ok: true;
      meta: Omit<DictionaryPackMeta, "enabled" | "importedAt" | "isBuiltIn">;
      entries: DictionaryEntry[];
      skippedCount: number;
      duplicateCount: number;
      errors: string[];
    }
  | {
      ok: false;
      error: string;
    };

function isValidSourceLanguage(v: unknown): v is DictionarySourceLanguage {
  return v === "Japanese" || v === "English";
}

function isValidPackLanguageScope(v: unknown): v is DictionaryPackLanguageScope {
  return v === "Japanese" || v === "English" || v === "mixed";
}

function isValidReviewStatus(v: unknown): v is DictionaryPackReviewStatus {
  return v === "pending" || v === "reviewed";
}

function isValidEntryReviewStatus(v: unknown): v is DictionaryEntryReviewStatus {
  return v === "reviewed" || v === "ai-unreviewed";
}

export function resolvePackPriority(
  pack: Pick<DictionaryPackMeta, "priority" | "isBuiltIn">
): number {
  if (typeof pack.priority === "number" && Number.isFinite(pack.priority)) {
    return Math.trunc(pack.priority);
  }
  return pack.isBuiltIn
    ? DICTIONARY_BUILTIN_DEFAULT_PRIORITY
    : DICTIONARY_IMPORTED_DEFAULT_PRIORITY;
}

function sanitizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function sanitizeExamples(raw: unknown): DictionaryExample[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: DictionaryExample[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const ex = item as Partial<DictionaryExample>;
    if (typeof ex.original !== "string" || typeof ex.translation !== "string") continue;
    const original = ex.original.trim();
    const translation = ex.translation.trim();
    const reading = typeof ex.reading === "string" ? ex.reading.trim() : "";
    if (!original || !translation) continue;
    out.push({ original, reading, translation });
  }
  return out.length > 0 ? out : undefined;
}

export function buildDictionaryEntryId(
  packId: string,
  normalizedTerm: string,
  normalizedReading: string
): string {
  return `${packId}:${normalizedTerm}:${normalizedReading}`;
}

/**
 * Validates and sanitizes a raw JSON object or JSON string representing a Kotoba Dictionary Pack.
 * Never throws; recomputes canonical `normalizedTerm`, `normalizedReading`, and `id`
 * using the existing `normalizeLookupText`.
 */
export function parseDictionaryPackFile(raw: unknown): DictionaryPackParseResult {
  let payload: unknown = raw;
  let approxBytes = 0;

  if (typeof raw === "string") {
    if (!raw.trim()) {
      return { ok: false, error: "ไฟล์พจนานุกรมว่างเปล่า" };
    }
    approxBytes = estimateUtf8Bytes(raw);
    if (approxBytes > DICTIONARY_MAX_PACK_IMPORT_BYTES) {
      return { ok: false, error: "ไฟล์พจนานุกรมมีขนาดใหญ่เกิน 25 MB" };
    }
    try {
      payload = JSON.parse(raw);
    } catch {
      return { ok: false, error: "ไม่สามารถอ่าน JSON จากไฟล์พจนานุกรมได้" };
    }
  } else {
    if (typeof raw !== "object" || raw === null) {
      return { ok: false, error: "รูปแบบไฟล์พจนานุกรมไม่ถูกต้อง (ไม่ใช่ JSON object)" };
    }
    try {
      approxBytes = estimateUtf8Bytes(JSON.stringify(raw));
    } catch {
      return { ok: false, error: "ไม่สามารถตรวจสอบขนาดไฟล์พจนานุกรมได้" };
    }
    if (approxBytes > DICTIONARY_MAX_PACK_IMPORT_BYTES) {
      return { ok: false, error: "ไฟล์พจนานุกรมมีขนาดใหญ่เกิน 25 MB" };
    }
  }

  if (typeof payload !== "object" || payload === null) {
    return { ok: false, error: "รูปแบบไฟล์พจนานุกรมไม่ถูกต้อง" };
  }

  const file = payload as Partial<DictionaryPackFile>;
  if (file.format !== DICTIONARY_PACK_FORMAT) {
    return { ok: false, error: "ไฟล์นี้ไม่ใช่ชุดพจนานุกรมของ Kotoba" };
  }
  if (file.version !== DICTIONARY_PACK_VERSION) {
    return { ok: false, error: "เวอร์ชันไฟล์พจนานุกรมไม่รองรับ" };
  }
  if (typeof file.pack !== "object" || file.pack === null) {
    return { ok: false, error: "ไม่พบข้อมูล metadata ของชุดพจนานุกรม (pack)" };
  }

  const hdr = file.pack;
  const packId = typeof hdr.packId === "string" ? hdr.packId.trim() : "";
  const name = typeof hdr.name === "string" ? hdr.name.trim() : "";
  const version = typeof hdr.version === "string" ? hdr.version.trim() : "";
  const license = typeof hdr.license === "string" ? hdr.license.trim() : "";
  const attribution = typeof hdr.attribution === "string" ? hdr.attribution.trim() : "";

  if (!packId || !/^[a-zA-Z0-9._-]{2,64}$/.test(packId)) {
    return { ok: false, error: "รหัสชุดพจนานุกรม (packId) ไม่ถูกต้อง" };
  }
  if (!name) {
    return { ok: false, error: "ไม่พบชื่อชุดพจนานุกรม (pack.name)" };
  }
  if (!version) {
    return { ok: false, error: "ไม่พบเวอร์ชันของชุดพจนานุกรม (pack.version)" };
  }
  if (!isValidPackLanguageScope(hdr.sourceLanguage)) {
    return { ok: false, error: "ภาษาของชุดพจนานุกรม (pack.sourceLanguage) ไม่ถูกต้อง" };
  }
  if (!license) {
    return { ok: false, error: "ต้องระบุข้อมูลสัญญาอนุญาต (pack.license)" };
  }
  if (hdr.reviewStatus !== undefined && !isValidReviewStatus(hdr.reviewStatus)) {
    return { ok: false, error: "สถานะการตรวจสอบ (pack.reviewStatus) ไม่ถูกต้อง" };
  }
  if (hdr.priority !== undefined && (typeof hdr.priority !== "number" || !Number.isFinite(hdr.priority))) {
    return { ok: false, error: "ลำดับความสำคัญของชุดพจนานุกรม (pack.priority) ไม่ถูกต้อง" };
  }
  if (hdr.note !== undefined && typeof hdr.note !== "string") {
    return { ok: false, error: "หมายเหตุของชุดพจนานุกรม (pack.note) ไม่ถูกต้อง" };
  }
  const note = typeof hdr.note === "string" && hdr.note.trim().length > 0 ? hdr.note.trim() : undefined;
  const priority =
    typeof hdr.priority === "number" && Number.isFinite(hdr.priority)
      ? Math.trunc(hdr.priority)
      : undefined;

  if (!Array.isArray(file.entries)) {
    return { ok: false, error: "ไม่พบรายการคำศัพท์ในไฟล์พจนานุกรม (entries)" };
  }
  if (file.entries.length === 0) {
    return { ok: false, error: "ชุดพจนานุกรมไม่มีรายการคำศัพท์" };
  }
  if (file.entries.length > DICTIONARY_MAX_PACK_ENTRIES) {
    return {
      ok: false,
      error: `ชุดพจนานุกรมมีจำนวนคำเกินขีดจำกัด (${DICTIONARY_MAX_PACK_ENTRIES.toLocaleString()} คำ)`,
    };
  }

  const entries: DictionaryEntry[] = [];
  const seenIds = new Set<string>();
  const errors: string[] = [];
  let skippedCount = 0;
  let duplicateCount = 0;
  let reviewedCount = 0;
  let aiUnreviewedCount = 0;

  const pushError = (msg: string) => {
    if (errors.length < DICTIONARY_MAX_PARSE_ERRORS) {
      errors.push(msg);
    }
  };

  for (let i = 0; i < file.entries.length; i++) {
    const rawItem = file.entries[i];
    const rowNo = i + 1;
    if (typeof rawItem !== "object" || rawItem === null) {
      skippedCount += 1;
      pushError(`รายการที่ ${rowNo}: รูปแบบข้อมูลไม่ถูกต้อง`);
      continue;
    }
    const item = rawItem as Partial<DictionaryPackEntryInput>;
    const term = typeof item.term === "string" ? item.term.trim() : "";
    const normalizedTerm = normalizeLookupText(term);
    if (!term || !normalizedTerm) {
      skippedCount += 1;
      pushError(`รายการที่ ${rowNo}: ไม่พบคำศัพท์ (term)`);
      continue;
    }

    const sourceLanguage: DictionarySourceLanguage | null = isValidSourceLanguage(item.sourceLanguage)
      ? item.sourceLanguage
      : hdr.sourceLanguage !== "mixed"
        ? hdr.sourceLanguage
        : null;
    if (!sourceLanguage) {
      skippedCount += 1;
      pushError(`รายการที่ ${rowNo} (${term}): ไม่ได้ระบุภาษาต้นทาง (sourceLanguage)`);
      continue;
    }

    if (item.reviewStatus !== undefined && !isValidEntryReviewStatus(item.reviewStatus)) {
      skippedCount += 1;
      pushError(
        `รายการที่ ${rowNo} (${term}): ค่า reviewStatus ไม่ถูกต้อง (รองรับเฉพาะ "reviewed" หรือ "ai-unreviewed")`
      );
      continue;
    }
    const entryReviewStatus = item.reviewStatus;

    const meanings = sanitizeStringArray(item.meanings);
    const englishGloss = sanitizeStringArray(item.englishGloss);
    if (meanings.length === 0 && englishGloss.length === 0) {
      skippedCount += 1;
      pushError(`รายการที่ ${rowNo} (${term}): ไม่พบคำแปล (meanings หรือ englishGloss)`);
      continue;
    }

    const reading =
      typeof item.reading === "string" && item.reading.trim().length > 0
        ? item.reading.trim()
        : null;
    const normalizedReading = reading ? normalizeLookupText(reading) : "";

    const id = buildDictionaryEntryId(packId, normalizedTerm, normalizedReading);
    if (seenIds.has(id)) {
      duplicateCount += 1;
      pushError(`รายการที่ ${rowNo} (${term}): ซ้ำกับรายการที่มีอยู่แล้วในไฟล์เดียวกัน`);
      continue;
    }
    seenIds.add(id);

    const partOfSpeech =
      typeof item.partOfSpeech === "string" && item.partOfSpeech.trim().length > 0
        ? item.partOfSpeech.trim()
        : null;
    const posTags = sanitizeStringArray(item.posTags);
    const jlptLevel =
      typeof item.jlptLevel === "string" && VALID_JLPT_LEVELS.has(item.jlptLevel as DictionaryJlptLevel)
        ? (item.jlptLevel as DictionaryJlptLevel)
        : null;
    const examples = sanitizeExamples(item.examples);
    const frequencyRank =
      typeof item.frequencyRank === "number" &&
      Number.isFinite(item.frequencyRank) &&
      item.frequencyRank >= 0
        ? Math.floor(item.frequencyRank)
        : undefined;

    if (entryReviewStatus === "reviewed") {
      reviewedCount += 1;
    } else if (entryReviewStatus === "ai-unreviewed") {
      aiUnreviewedCount += 1;
    }

    entries.push({
      id,
      packId,
      sourceLanguage,
      term,
      normalizedTerm,
      reading,
      normalizedReading,
      partOfSpeech,
      ...(posTags.length > 0 ? { posTags } : {}),
      meanings,
      ...(englishGloss.length > 0 ? { englishGloss } : {}),
      ...(jlptLevel ? { jlptLevel } : {}),
      ...(examples ? { examples } : {}),
      ...(frequencyRank !== undefined ? { frequencyRank } : {}),
      ...(entryReviewStatus ? { reviewStatus: entryReviewStatus } : {}),
    });
  }

  if (entries.length === 0) {
    return { ok: false, error: "ไม่พบรายการคำศัพท์ที่สมบูรณ์ในไฟล์พจนานุกรม" };
  }

  const hasEntryReviewStats = reviewedCount > 0 || aiUnreviewedCount > 0;

  return {
    ok: true,
    meta: {
      packId,
      name,
      version,
      sourceLanguage: hdr.sourceLanguage,
      entryCount: entries.length,
      approxBytes,
      license,
      attribution,
      ...(note ? { note } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(hdr.reviewStatus ? { reviewStatus: hdr.reviewStatus } : {}),
      ...(hasEntryReviewStats ? { reviewedCount, aiUnreviewedCount } : {}),
    },
    entries,
    skippedCount,
    duplicateCount,
    errors,
  };
}

// ─── Ranking, Homophone Grouping & TranslationData Mapping ────────────────────

export interface DictionaryCandidateMatch {
  entry: DictionaryEntry;
  packName: string;
  packPriority?: number;
  matchType: DictionaryMatchType;
  depth: number;
  deinflectionSteps: string[];
}

/**
 * Deduplicates candidate matches across multiple enabled packs for the same
 * `(normalizedTerm, normalizedReading)` pair (Stage 4 Step 2):
 * - Lowest `packPriority` wins (built-in default 0, imported default 100).
 * - Ties break deterministically by `packId` alphabetically (code-point order).
 * - Never merges glosses from different packs.
 */
export function dedupeCrossPackMatches(
  candidates: readonly DictionaryCandidateMatch[]
): DictionaryCandidateMatch[] {
  if (!Array.isArray(candidates) || candidates.length <= 1) {
    return Array.isArray(candidates) ? [...candidates] : [];
  }

  const winnerByTermReading = new Map<string, { priority: number; packId: string }>();

  for (const cand of candidates) {
    const key = `${cand.entry.normalizedTerm}\0${cand.entry.normalizedReading}`;
    const priority =
      typeof cand.packPriority === "number" && Number.isFinite(cand.packPriority)
        ? Math.trunc(cand.packPriority)
        : DICTIONARY_IMPORTED_DEFAULT_PRIORITY;
    const packId = cand.entry.packId;
    const prev = winnerByTermReading.get(key);
    if (
      !prev ||
      priority < prev.priority ||
      (priority === prev.priority && packId < prev.packId)
    ) {
      winnerByTermReading.set(key, { priority, packId });
    }
  }

  return candidates.filter((cand) => {
    const key = `${cand.entry.normalizedTerm}\0${cand.entry.normalizedReading}`;
    const winner = winnerByTermReading.get(key);
    return winner ? cand.entry.packId === winner.packId : true;
  });
}

const MATCH_TYPE_RANK: Record<DictionaryMatchType, number> = {
  exact: 0,
  reading: 1,
  deinflected: 2,
};

/**
 * Data-driven canonical lexeme aliases applied ONLY when ranking/grouping `deinflected` hits.
 * Prevents inflected forms such as よかった / よくない / よくなかった / よくて from splitting
 * into duplicate headwords (いい vs よい) even when generic i-adjective rules also emit よい.
 * Exact and reading lookups of よい are completely unaffected.
 */
const DEINFLECTED_LEXEME_ALIASES: Readonly<Record<string, string>> = {
  よい: "いい",
  良い: "いい",
};

function getDedupLexemeKey(match: DictionaryCandidateMatch): string {
  if (match.matchType === "deinflected") {
    return DEINFLECTED_LEXEME_ALIASES[match.entry.normalizedTerm] ?? match.entry.normalizedTerm;
  }
  return match.entry.normalizedTerm;
}

function isAliasedDeinflectedMatch(match: DictionaryCandidateMatch): boolean {
  return (
    match.matchType === "deinflected" &&
    Object.prototype.hasOwnProperty.call(DEINFLECTED_LEXEME_ALIASES, match.entry.normalizedTerm)
  );
}

function compareMatches(a: DictionaryCandidateMatch, b: DictionaryCandidateMatch): number {
  const typeDiff = MATCH_TYPE_RANK[a.matchType] - MATCH_TYPE_RANK[b.matchType];
  if (typeDiff !== 0) return typeDiff;

  const depthDiff = a.depth - b.depth;
  if (depthDiff !== 0) return depthDiff;

  // Prefer canonical headword over aliased variant (e.g. いい over よい on deinflected hits).
  const aliasDiff = (isAliasedDeinflectedMatch(a) ? 1 : 0) - (isAliasedDeinflectedMatch(b) ? 1 : 0);
  if (aliasDiff !== 0) return aliasDiff;

  // Prefer Thai glosses over English-only fallback entries.
  const aHasThai = a.entry.meanings.length > 0 ? 0 : 1;
  const bHasThai = b.entry.meanings.length > 0 ? 0 : 1;
  if (aHasThai !== bHasThai) return aHasThai - bHasThai;

  const aFreq = a.entry.frequencyRank ?? Number.POSITIVE_INFINITY;
  const bFreq = b.entry.frequencyRank ?? Number.POSITIVE_INFINITY;
  if (aFreq !== bFreq) return aFreq - bFreq;

  const termCmp = a.entry.normalizedTerm.localeCompare(b.entry.normalizedTerm);
  if (termCmp !== 0) return termCmp;

  const readCmp = a.entry.normalizedReading.localeCompare(b.entry.normalizedReading);
  if (readCmp !== 0) return readCmp;

  return a.entry.id.localeCompare(b.entry.id);
}

/**
 * Ranks candidate matches and groups up to `maxHeadwords` (default 3) distinct headwords
 * for homophone / ambiguity handling (Amendment B):
 * - Exact headword matches always outrank reading matches; deinflected matches never outrank exact matches.
 * - When the surface is entirely hiragana/katakana and a kana-headword `exact` match wins,
 *   distinct-headword `reading` matches are also surfaced as alternates ranked after the exact match
 *   (e.g. いる -> いる + 要る), still capped at `maxHeadwords`.
 * - Non-kana exact matches (e.g. kanji headwords) are never diluted by reading/deinflected candidates.
 * - For `deinflected` hits only, `DEINFLECTED_LEXEME_ALIASES` collapses variant lexemes (e.g. よい -> いい).
 */
export function rankAndGroupDictionaryMatches(
  candidates: readonly DictionaryCandidateMatch[],
  maxHeadwords: number = DICTIONARY_MAX_HOMOPHONE_HEADWORDS,
  options?: { surfaceIsKanaOnly?: boolean }
): DictionaryLookupHit | null {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;

  const sorted = [...candidates].sort(compareMatches);
  const primary = sorted[0];
  const limit = Math.max(1, Math.floor(maxHeadwords));

  const primaryIsKanaExact =
    primary.matchType === "exact" && KANA_ONLY_RE.test(primary.entry.normalizedTerm);
  const allowKanaReadingAlternates =
    primaryIsKanaExact && (options?.surfaceIsKanaOnly ?? true);

  const primaryLexemeKey = getDedupLexemeKey(primary);
  const seenLexemes = new Set<string>([primaryLexemeKey]);
  const seenExactTermReadings = new Set<string>(
    primary.matchType === "exact"
      ? [`${primaryLexemeKey}\0${primary.entry.normalizedReading}`]
      : []
  );
  const alternateMatches: DictionaryCandidateMatch[] = [];

  for (let i = 1; i < sorted.length && alternateMatches.length + 1 < limit; i++) {
    const cand = sorted[i];
    const sameTier = cand.matchType === primary.matchType;
    const isAllowedKanaReadingAlternate = allowKanaReadingAlternates && cand.matchType === "reading";
    if (!sameTier && !isAllowedKanaReadingAlternate) break;

    const lexemeKey = getDedupLexemeKey(cand);
    if (primary.matchType === "exact" && cand.matchType === "exact") {
      // Within-tier exact matches dedupe by (lexemeKey, normalizedReading) so heteronyms
      // of one kanji headword (e.g. 辛い: からい / つらい) both surface up to the cap of 3.
      const exactKey = `${lexemeKey}\0${cand.entry.normalizedReading}`;
      if (seenExactTermReadings.has(exactKey)) continue;
      seenExactTermReadings.add(exactKey);
      seenLexemes.add(lexemeKey);
    } else {
      if (seenLexemes.has(lexemeKey)) continue;
      seenLexemes.add(lexemeKey);
    }
    alternateMatches.push(cand);
  }

  const alternates: DictionaryAlternateMatch[] = alternateMatches.map((m) => {
    const isEnglishFallback = m.entry.meanings.length === 0 && (m.entry.englishGloss?.length ?? 0) > 0;
    return {
      matchedTerm: m.entry.term,
      matchedReading: m.entry.reading,
      partOfSpeech: m.entry.partOfSpeech,
      meanings: m.entry.meanings,
      ...(m.entry.englishGloss ? { englishGloss: m.entry.englishGloss } : {}),
      isEnglishFallback,
      jlptLevel: m.entry.jlptLevel ?? null,
      ...(m.deinflectionSteps.length > 0
        ? { deinflectionSteps: [...m.deinflectionSteps] }
        : {}),
    };
  });

  const primaryIsEnglishFallback =
    primary.entry.meanings.length === 0 && (primary.entry.englishGloss?.length ?? 0) > 0;

  const meta: DictionaryHitMeta = {
    matchedTerm: primary.entry.term,
    matchedReading: primary.entry.reading,
    partOfSpeech: primary.entry.partOfSpeech,
    deinflectionSteps: [...primary.deinflectionSteps],
    packId: primary.entry.packId,
    packName: primary.packName,
    jlptLevel: primary.entry.jlptLevel ?? null,
    isEnglishFallback: primaryIsEnglishFallback,
    matchType: primary.matchType,
    alternates,
  };

  return {
    entry: primary.entry,
    alternates: alternateMatches.map((m) => m.entry),
    meta,
  };
}

function formatEntryGloss(
  entry: Pick<DictionaryEntry, "meanings" | "englishGloss">,
  separator: string,
  maxItems?: number
): string {
  const hasThai = entry.meanings.length > 0;
  const sourceList = hasThai ? entry.meanings : entry.englishGloss ?? [];
  const sliced = maxItems ? sourceList.slice(0, maxItems) : sourceList;
  const joined = sliced.join(separator);
  if (!joined) return "";
  return hasThai ? joined : `[EN] ${joined}`;
}

/**
 * Maps a `DictionaryLookupHit` to a strictly `TranslationDataSchema`-compliant `TranslationData`
 * object alongside `DictionaryHitMeta`:
 * - Single headword: Thai glosses joined by ` · `; English-only glosses prefixed with `[EN] `.
 * - Multi-headword homophones (up to 3 distinct headwords, Amendment B):
 *   `<term1>: <gloss1> / <term2>: <gloss2> / <term3>: <gloss3>`
 *   (e.g. `橋: สะพาน / 箸: ตะเกียบ / 端: ขอบ, ปลาย`).
 * - Reading rule (Decision #2): `reading: null` on deinflected hits so the base form's reading
 *   is never misread as the inflected surface form (canonical term + reading live in `meta`).
 */
export function mapDictionaryHitToTranslationData(
  hit: DictionaryLookupHit,
  originalInputText: string
): { data: TranslationData; meta: DictionaryHitMeta } {
  const originalText = originalInputText.trim() || hit.entry.term;

  let translatedText: string;
  let hasSameTermHeteronyms = false;
  if (hit.alternates.length > 0) {
    const allEntries = [hit.entry, ...hit.alternates].slice(0, DICTIONARY_MAX_HOMOPHONE_HEADWORDS);
    const termCounts = new Map<string, number>();
    for (const e of allEntries) {
      termCounts.set(e.term, (termCounts.get(e.term) ?? 0) + 1);
    }
    hasSameTermHeteronyms = Array.from(termCounts.values()).some((count) => count > 1);
    translatedText = allEntries
      .map((e) => {
        const readingText = typeof e.reading === "string" ? e.reading.trim() : "";
        const showReadingInline =
          (termCounts.get(e.term) ?? 0) > 1 && readingText.length > 0 && readingText !== e.term;
        const label = showReadingInline ? `${e.term} (${readingText})` : e.term;
        return `${label}: ${formatEntryGloss(e, ", ", 3)}`;
      })
      .join(" / ");
  } else {
    translatedText = formatEntryGloss(hit.entry, " · ");
  }

  // Decision #2 & Stage 5 heteronym rule: omit top-level reading on deinflected hits and on
  // multi-reading heteronym hits (readings are labeled inline per entry in translatedText).
  const reading =
    hit.meta.matchType === "deinflected" || hasSameTermHeteronyms
      ? null
      : hit.entry.reading ?? null;

  const data: TranslationData = {
    originalText,
    reading,
    translatedText,
    sourceLanguage: hit.entry.sourceLanguage,
    targetLanguage: "Thai",
  };

  return {
    data,
    meta: hit.meta,
  };
}
