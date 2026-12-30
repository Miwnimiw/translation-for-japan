import { normalizeLookupText } from "./translation-cache";

// Pure Japanese Grammar & Particle Pack core — zero DOM, zero IndexedDB, zero network.
// Strictly separate from the 228k vocabulary packs so grammar explanations never pollute
// word lookup rankings and remain lightweight (~80-150 KB JSON) for instant 0-Token matching.

export const GRAMMAR_PACK_FORMAT = "kotoba-grammar-pack" as const;
export const GRAMMAR_PACK_VERSION = 1 as const;
export const GRAMMAR_PACK_PUBLIC_URL = "/dictionaries/kotoba-grammar-n5-n1-th-v1.json";

export type GrammarJlptLevel = "N5" | "N4" | "N3" | "N2" | "N1";
export type GrammarCategory = "particle" | "grammar";
export type GrammarMatchMode = "substring" | "particle" | "sentence-final";

export interface GrammarExample {
  original: string;
  reading: string;
  translation: string;
}

export interface GrammarPackEntry {
  id: string;
  pattern: string;
  reading?: string | null;
  level: GrammarJlptLevel;
  category: GrammarCategory;
  meaning: string;
  formation: string;
  explanation: string;
  comparison?: string | null;
  patterns: string[];
  matchMode?: GrammarMatchMode;
  examples: GrammarExample[];
}

export interface GrammarPackHeader {
  packId: string;
  name: string;
  version: string;
  sourceLanguage: "Japanese";
  license: string;
  attribution: string;
  note?: string;
}

export interface GrammarPackFile {
  format: typeof GRAMMAR_PACK_FORMAT;
  version: typeof GRAMMAR_PACK_VERSION;
  pack: GrammarPackHeader;
  entries: GrammarPackEntry[];
}

export interface GrammarMatch {
  entry: GrammarPackEntry;
  matchedText: string;
  start: number;
  end: number;
}

export type GrammarPackParseResult =
  | {
      ok: true;
      pack: GrammarPackHeader;
      entries: GrammarPackEntry[];
    }
  | {
      ok: false;
      error: string;
    };

const VALID_LEVELS = new Set<GrammarJlptLevel>(["N5", "N4", "N3", "N2", "N1"]);
const VALID_CATEGORIES = new Set<GrammarCategory>(["particle", "grammar"]);
const VALID_MATCH_MODES = new Set<GrammarMatchMode>([
  "substring",
  "particle",
  "sentence-final",
]);

const JP_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\u3005\u30FC]/;
const KANJI_OR_KATAKANA_OR_DIGIT_RE =
  /[\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\u30050-9０-９」』）)]/;
const SENTENCE_FINAL_BOUNDARY_RE = /^[\s。！？!?、,.」』）)]*$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates and normalizes a `kotoba-grammar-pack` v1 JSON payload.
 */
export function parseGrammarPackFile(raw: string | unknown): GrammarPackParseResult {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, error: "ไฟล์ Grammar Pack ไม่ใช่ JSON ที่ถูกต้อง" };
    }
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: "โครงสร้าง Grammar Pack ไม่ถูกต้อง (ต้องเป็น JSON object)" };
  }
  if (parsed.format !== GRAMMAR_PACK_FORMAT) {
    return { ok: false, error: `format ไม่ถูกต้อง (ต้องเป็น "${GRAMMAR_PACK_FORMAT}")` };
  }
  if (parsed.version !== GRAMMAR_PACK_VERSION) {
    return { ok: false, error: `version ไม่รองรับ (รองรับ version ${GRAMMAR_PACK_VERSION})` };
  }
  if (!isPlainObject(parsed.pack)) {
    return { ok: false, error: "ไม่พบข้อมูลส่วนหัว pack" };
  }

  const p = parsed.pack;
  const packId = typeof p.packId === "string" ? p.packId.trim() : "";
  const name = typeof p.name === "string" ? p.name.trim() : "";
  const version = typeof p.version === "string" ? p.version.trim() : "";
  const license = typeof p.license === "string" ? p.license.trim() : "";
  const attribution = typeof p.attribution === "string" ? p.attribution.trim() : "";

  if (!packId || !name || !version) {
    return { ok: false, error: "ข้อมูล pack header (packId, name, version) ไม่ครบถ้วน" };
  }

  if (!Array.isArray(parsed.entries) || parsed.entries.length === 0) {
    return { ok: false, error: "entries ว่างเปล่าหรือไม่ใช่ array" };
  }

  const seenIds = new Set<string>();
  const entries: GrammarPackEntry[] = [];

  for (let i = 0; i < parsed.entries.length; i += 1) {
    const item = parsed.entries[i];
    if (!isPlainObject(item)) {
      return { ok: false, error: `รายการ entries[${i}] ไม่ใช่ object` };
    }
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const pattern = typeof item.pattern === "string" ? item.pattern.trim() : "";
    const level = item.level as GrammarJlptLevel;
    const category = item.category as GrammarCategory;
    const meaning = typeof item.meaning === "string" ? item.meaning.trim() : "";
    const formation = typeof item.formation === "string" ? item.formation.trim() : "";
    const explanation = typeof item.explanation === "string" ? item.explanation.trim() : "";

    if (!id || seenIds.has(id)) {
      return { ok: false, error: `entries[${i}] มี id ว่างหรือซ้ำ (${id})` };
    }
    if (!pattern || !meaning || !formation || !explanation) {
      return { ok: false, error: `entries[${i}] (${id}) ขาด pattern/meaning/formation/explanation` };
    }
    if (!VALID_LEVELS.has(level)) {
      return { ok: false, error: `entries[${i}] (${id}) มี level ไม่ถูกต้อง` };
    }
    if (!VALID_CATEGORIES.has(category)) {
      return { ok: false, error: `entries[${i}] (${id}) มี category ไม่ถูกต้อง` };
    }

    const rawPatterns = Array.isArray(item.patterns) ? item.patterns : [];
    const patterns = Array.from(
      new Set(
        rawPatterns
          .filter((s): s is string => typeof s === "string")
          .map((s) => normalizeLookupText(s))
          .filter((s) => s.length > 0)
      )
    );
    if (patterns.length === 0) {
      return { ok: false, error: `entries[${i}] (${id}) ต้องมี patterns อย่างน้อย 1 รายการ` };
    }

    const rawMode = item.matchMode;
    const matchMode: GrammarMatchMode =
      typeof rawMode === "string" && VALID_MATCH_MODES.has(rawMode as GrammarMatchMode)
        ? (rawMode as GrammarMatchMode)
        : category === "particle"
          ? "particle"
          : "substring";

    const examples: GrammarExample[] = [];
    if (Array.isArray(item.examples)) {
      for (const ex of item.examples) {
        if (!isPlainObject(ex)) continue;
        const original = typeof ex.original === "string" ? ex.original.trim() : "";
        const translation = typeof ex.translation === "string" ? ex.translation.trim() : "";
        if (!original || !translation) continue;
        const reading = typeof ex.reading === "string" ? ex.reading.trim() : "";
        examples.push({ original, reading, translation });
      }
    }

    seenIds.add(id);
    entries.push({
      id,
      pattern,
      reading: typeof item.reading === "string" && item.reading.trim() ? item.reading.trim() : null,
      level,
      category,
      meaning,
      formation,
      explanation,
      comparison:
        typeof item.comparison === "string" && item.comparison.trim()
          ? item.comparison.trim()
          : null,
      patterns,
      matchMode,
      examples,
    });
  }

  return {
    ok: true,
    pack: {
      packId,
      name,
      version,
      sourceLanguage: "Japanese",
      license: license || "MIT",
      attribution: attribution || "Kotoba",
      note: typeof p.note === "string" ? p.note.trim() : undefined,
    },
    entries,
  };
}

interface CompiledPattern {
  entry: GrammarPackEntry;
  needle: string;
  mode: GrammarMatchMode;
}

const compiledCache = new WeakMap<readonly GrammarPackEntry[], CompiledPattern[]>();

function getCompiledPatterns(entries: readonly GrammarPackEntry[]): CompiledPattern[] {
  const cached = compiledCache.get(entries);
  if (cached) return cached;

  const list: CompiledPattern[] = [];
  for (const entry of entries) {
    const mode: GrammarMatchMode =
      entry.matchMode ?? (entry.category === "particle" ? "particle" : "substring");
    for (const needle of entry.patterns) {
      if (!needle) continue;
      list.push({ entry, needle, mode });
    }
  }

  // Longer patterns first; tie-break grammar structures ahead of standalone particles.
  list.sort((a, b) => {
    const lenDiff = b.needle.length - a.needle.length;
    if (lenDiff !== 0) return lenDiff;
    const catScoreA = a.entry.category === "grammar" ? 0 : 1;
    const catScoreB = b.entry.category === "grammar" ? 0 : 1;
    if (catScoreA !== catScoreB) return catScoreA - catScoreB;
    return a.entry.id.localeCompare(b.entry.id);
  });

  compiledCache.set(entries, list);
  return list;
}

function isRangeCovered(covered: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    if (covered[i] === 1) return true;
  }
  return false;
}

function markRangeCovered(covered: Uint8Array, start: number, end: number): void {
  for (let i = start; i < end; i += 1) {
    covered[i] = 1;
  }
}

function isValidParticleMatch(
  text: string,
  needle: string,
  start: number,
  end: number,
  mode: GrammarMatchMode
): boolean {
  // Exact standalone lookup (e.g. user types "は" or "しか" directly) is always valid.
  if (start === 0 && end === text.length) {
    return true;
  }

  if (mode === "sentence-final") {
    if (start === 0) return false;
    const tail = text.slice(end);
    return SENTENCE_FINAL_BOUNDARY_RE.test(tail);
  }

  // Never match a particle at position 0 of a longer phrase/sentence.
  if (start === 0) return false;

  // Multi-character particles (から, まで, より, しか, だけ, ばかり, ほど, くらい, さえ, etc.)
  if (needle.length >= 2) {
    const prev = text[start - 1] ?? "";
    if (!prev || /\s/.test(prev)) return false;
    // Guard common verb stem collision: わかる negative/passive/causative (わからない, よくわからなかった)
    if (
      needle === "から" &&
      prev === "わ" &&
      /^(?:ない|なか|なく|なけ|ず|れ|せ|ん)/.test(text.slice(end))
    ) {
      return false;
    }
    if (KANJI_OR_KATAKANA_OR_DIGIT_RE.test(prev)) {
      return true;
    }
    // After Hiragana, require at least 2 preceding characters (e.g. これから, 食べたから, いつまで)
    // to avoid false hits inside short hiragana words.
    return start >= 2;
  }

  // Single-character particles:
  // "を" almost exclusively marks direct objects in modern Japanese.
  if (needle === "を") {
    return JP_CHAR_RE.test(text[start - 1] ?? "");
  }

  // Other 1-char particles (は, が, に, で, へ, と, も, の, や):
  // Require preceding Kanji / Katakana / digit / closing quote to prevent false hits inside pure-hiragana words
  // (e.g. "かわいい", "とても", "わからない").
  const prevChar = text[start - 1] ?? "";
  return KANJI_OR_KATAKANA_OR_DIGIT_RE.test(prevChar);
}

/**
 * Detects matching JLPT N5-N1 grammar patterns and particles in Japanese text (0 Token).
 * - Non-Japanese input returns `[]`.
 * - Longest patterns claim spans first so inner particles don't create false-positive noise.
 * - Single-char particles apply boundary/script guards unless looked up standalone.
 */
export function matchGrammarInText(
  rawText: string,
  entries: readonly GrammarPackEntry[],
  options?: { maxMatches?: number }
): GrammarMatch[] {
  const text = normalizeLookupText(rawText);
  if (!text || !JP_CHAR_RE.test(text) || entries.length === 0) {
    return [];
  }

  const maxMatches = options?.maxMatches ?? 12;
  const compiled = getCompiledPatterns(entries);
  const covered = new Uint8Array(text.length);
  const matchedEntryIds = new Set<string>();
  const matches: GrammarMatch[] = [];

  for (const item of compiled) {
    if (matchedEntryIds.has(item.entry.id)) continue;

    let searchFrom = 0;
    while (searchFrom <= text.length - item.needle.length) {
      const idx = text.indexOf(item.needle, searchFrom);
      if (idx === -1) break;
      const end = idx + item.needle.length;

      if (!isRangeCovered(covered, idx, end)) {
        const passesGuard =
          item.mode === "substring"
            ? true
            : isValidParticleMatch(text, item.needle, idx, end, item.mode);

        if (passesGuard) {
          matchedEntryIds.add(item.entry.id);
          markRangeCovered(covered, idx, end);
          matches.push({
            entry: item.entry,
            matchedText: item.needle,
            start: idx,
            end,
          });
          break;
        }
      }

      searchFrom = idx + 1;
    }
  }

  // Present grammar structures first, then particles; within each group, order by appearance in text.
  matches.sort((a, b) => {
    const catA = a.entry.category === "grammar" ? 0 : 1;
    const catB = b.entry.category === "grammar" ? 0 : 1;
    if (catA !== catB) return catA - catB;
    if (a.start !== b.start) return a.start - b.start;
    return b.matchedText.length - a.matchedText.length;
  });

  return matches.slice(0, maxMatches);
}

/**
 * Searches/filters Grammar Pack entries by free text (pattern, reading, Thai meaning/explanation),
 * JLPT level, and category for the built-in 0-Token Grammar Reference browser.
 */
export function searchGrammarEntries(
  entries: readonly GrammarPackEntry[],
  query = "",
  filters?: {
    level?: GrammarJlptLevel | "ALL";
    category?: GrammarCategory | "ALL";
  }
): GrammarPackEntry[] {
  const q = normalizeLookupText(query).toLowerCase();
  const levelFilter = filters?.level ?? "ALL";
  const categoryFilter = filters?.category ?? "ALL";

  return entries.filter((entry) => {
    if (levelFilter !== "ALL" && entry.level !== levelFilter) return false;
    if (categoryFilter !== "ALL" && entry.category !== categoryFilter) return false;
    if (!q) return true;

    const haystacks = [
      entry.pattern,
      entry.reading ?? "",
      entry.meaning,
      entry.explanation,
      entry.formation,
      ...entry.patterns,
    ];
    return haystacks.some((h) => h.toLowerCase().includes(q));
  });
}
