import {
  dedupeCrossPackMatches,
  isDictionaryPosCompatible,
  rankAndGroupDictionaryMatches,
  resolvePackPriority,
  type DictionaryCandidateMatch,
} from "./dictionary-core";
import type {
  DictionaryAlternateMatch,
  DictionaryEntry,
  DictionaryJlptLevel,
  DictionaryMatchType,
  DictionaryPackMeta,
} from "./dictionary-types";
import { deinflectJapanese } from "./jp-deinflect";
import { normalizeLookupText } from "./translation-cache";
import type { SourceLanguage } from "./types";

// Pure, zero-dependency Yomitan-style Japanese Longest-Match Sentence Scanner.
// Splits Japanese sentences into dictionary-verified vocabulary tokens (including
// conjugated verbs, adjectives, and noun+copula forms via `deinflectJapanese`) at 0 Token.

export const SENTENCE_SCAN_MAX_LENGTH = 240;
export const SENTENCE_SCAN_MAX_WINDOW = 14;
export const SENTENCE_SCAN_MAX_WORDS = 24;

const JP_SCAN_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\u3005\u30FC]/;
const HIRAGANA_ONLY_RE = /^[\u3040-\u309F\u30FC]+$/;
const KANA_ONLY_RE = /^[\u3040-\u309F\u30A0-\u30FF\u30FC]+$/;
const SENTENCE_PUNCT_OR_SPACE_RE = /[\s。！？、,.!?…「」『』（）()【】《》〈〉—–:;]/;

export interface SentenceTokenMatch {
  surface: string;
  start: number;
  end: number;
  matchedTerm: string;
  matchedReading: string | null;
  partOfSpeech: string | null;
  meanings: string[];
  englishGloss?: string[];
  jlptLevel: DictionaryJlptLevel | null;
  matchType: DictionaryMatchType;
  deinflectionSteps: string[];
  /** Stem-outward Thai label (e.g. "ทำจนเสร็จ/เผลอทำ (ภาษาพูด) · รูปอดีต"), or null if uninflected */
  deinflectionLabel: string | null;
  alternates: DictionaryAlternateMatch[];
  packName: string;
}

export interface SentenceScanResult {
  words: SentenceTokenMatch[];
  scannedLength: number;
  truncated: boolean;
}

export interface SentenceLookupTables {
  rowsByTerm: ReadonlyMap<string, readonly DictionaryEntry[]>;
  rowsByReading: ReadonlyMap<string, readonly DictionaryEntry[]>;
  enabledPacks: ReadonlyMap<string, DictionaryPackMeta>;
}

interface TextChunk {
  text: string;
  offset: number;
}

function splitJapaneseChunks(text: string): TextChunk[] {
  const chunks: TextChunk[] = [];
  let start = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (JP_SCAN_CHAR_RE.test(ch)) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      chunks.push({ text: text.slice(start, i), offset: start });
      start = -1;
    }
  }
  if (start !== -1) {
    chunks.push({ text: text.slice(start), offset: start });
  }
  return chunks;
}

/**
 * Decides whether a Japanese input should trigger the 0-Token sentence vocabulary scanner.
 * - Skips English, empty inputs, and single-word dictionary hits (already shown in main card).
 */
export function shouldScanJapaneseSentence(
  rawText: string,
  sourceLanguage: SourceLanguage,
  options?: { isSingleWordDictionaryHit?: boolean }
): boolean {
  if (sourceLanguage !== "Japanese") return false;
  if (options?.isSingleWordDictionaryHit) return false;
  const normalized = normalizeLookupText(rawText);
  if (normalized.length < 2) return false;
  if (!JP_SCAN_CHAR_RE.test(normalized)) return false;
  // Show for multi-char phrases/sentences (anything with punctuation/spaces or >= 3 Japanese chars)
  if (SENTENCE_PUNCT_OR_SPACE_RE.test(normalized)) return true;
  return normalized.length >= 3;
}

function isSingleCharHiragana(slice: string): boolean {
  return slice.length === 1 && HIRAGANA_ONLY_RE.test(slice);
}

function isPureParticleEntry(entry: DictionaryEntry): boolean {
  if (Array.isArray(entry.posTags) && entry.posTags.length > 0) {
    return entry.posTags.every((tag) => tag.trim().toLowerCase() === "particle");
  }
  const pos = (entry.partOfSpeech ?? "").trim().toLowerCase();
  return pos === "particle" || pos === "คำช่วย";
}

function formatStemOutwardLabel(steps: readonly string[]): string | null {
  if (!Array.isArray(steps) || steps.length === 0) return null;
  return [...steps].reverse().join(" · ");
}

/**
 * Pre-pass: enumerates all candidate substrings (window 1..MAX_WINDOW) across contiguous
 * Japanese chunks, runs `deinflectJapanese()` on multi-char slices, and returns deduplicated
 * IndexedDB index keys for a single batched readonly transaction.
 */
export function collectSentenceLookupKeys(rawText: string): {
  scannedText: string;
  truncated: boolean;
  termKeys: string[];
  readingKeys: string[];
} {
  const normalized = normalizeLookupText(rawText);
  const truncated = normalized.length > SENTENCE_SCAN_MAX_LENGTH;
  const scannedText = truncated ? normalized.slice(0, SENTENCE_SCAN_MAX_LENGTH) : normalized;

  if (!scannedText || !JP_SCAN_CHAR_RE.test(scannedText)) {
    return { scannedText, truncated, termKeys: [], readingKeys: [] };
  }

  const termKeySet = new Set<string>();
  const readingKeySet = new Set<string>();
  const chunks = splitJapaneseChunks(scannedText);

  for (const chunk of chunks) {
    const chunkLen = chunk.text.length;
    for (let i = 0; i < chunkLen; i += 1) {
      const maxLen = Math.min(SENTENCE_SCAN_MAX_WINDOW, chunkLen - i);
      for (let len = 1; len <= maxLen; len += 1) {
        const slice = chunk.text.slice(i, i + len);
        if (isSingleCharHiragana(slice)) continue;

        const isKanaOnly = KANA_ONLY_RE.test(slice);
        if (len === 1) {
          // Length-1 Kanji / Katakana: exact term lookup only (never reading, never deinflect).
          termKeySet.add(slice);
          continue;
        }

        const cands = deinflectJapanese(slice);
        for (const cand of cands) {
          termKeySet.add(cand.term);
          if (isKanaOnly) {
            readingKeySet.add(cand.term);
          }
        }
      }
    }
  }

  return {
    scannedText,
    truncated,
    termKeys: Array.from(termKeySet),
    readingKeys: Array.from(readingKeySet),
  };
}

function resolveSliceAgainstTables(
  slice: string,
  tables: SentenceLookupTables
): ReturnType<typeof rankAndGroupDictionaryMatches> {
  if (isSingleCharHiragana(slice)) return null;

  const isKanaOnly = KANA_ONLY_RE.test(slice);
  const candidates =
    slice.length === 1
      ? [{ term: slice, steps: [] as string[], requiredPos: "any" as const, depth: 0 }]
      : deinflectJapanese(slice);

  const matches: DictionaryCandidateMatch[] = [];

  for (const cand of candidates) {
    const termRows = tables.rowsByTerm.get(cand.term);
    if (termRows && termRows.length > 0) {
      for (const entry of termRows) {
        if (entry.sourceLanguage !== "Japanese") continue;
        const pack = tables.enabledPacks.get(entry.packId);
        if (!pack) continue;
        if (isPureParticleEntry(entry)) continue;
        if (!isDictionaryPosCompatible(entry, cand.requiredPos)) continue;
        matches.push({
          entry,
          packName: pack.name,
          packPriority: resolvePackPriority(pack),
          matchType: cand.depth === 0 ? "exact" : "deinflected",
          depth: cand.depth,
          deinflectionSteps: cand.steps,
        });
      }
    }

    if (isKanaOnly && slice.length >= 2) {
      const readingRows = tables.rowsByReading.get(cand.term);
      if (readingRows && readingRows.length > 0) {
        for (const entry of readingRows) {
          if (entry.sourceLanguage !== "Japanese") continue;
          const pack = tables.enabledPacks.get(entry.packId);
          if (!pack) continue;
          if (isPureParticleEntry(entry)) continue;
          if (!isDictionaryPosCompatible(entry, cand.requiredPos)) continue;
          matches.push({
            entry,
            packName: pack.name,
            packPriority: resolvePackPriority(pack),
            matchType: cand.depth === 0 ? "reading" : "deinflected",
            depth: cand.depth,
            deinflectionSteps: cand.steps,
          });
        }
      }
    }
  }

  if (matches.length === 0) return null;
  const deduped = dedupeCrossPackMatches(matches);
  return rankAndGroupDictionaryMatches(deduped, undefined, {
    surfaceIsKanaOnly: isKanaOnly,
  });
}

/**
 * Pure Yomitan-style greedy left-to-right longest-match scanner over pre-fetched dictionary rows.
 */
export function scanJapaneseSentenceWithTables(
  rawText: string,
  tables: SentenceLookupTables,
  options?: { maxWords?: number }
): SentenceScanResult {
  const normalized = normalizeLookupText(rawText);
  const truncated = normalized.length > SENTENCE_SCAN_MAX_LENGTH;
  const scannedText = truncated ? normalized.slice(0, SENTENCE_SCAN_MAX_LENGTH) : normalized;
  const maxWords = options?.maxWords ?? SENTENCE_SCAN_MAX_WORDS;

  if (!scannedText || !JP_SCAN_CHAR_RE.test(scannedText) || tables.enabledPacks.size === 0) {
    return { words: [], scannedLength: scannedText.length, truncated };
  }

  const chunks = splitJapaneseChunks(scannedText);
  const words: SentenceTokenMatch[] = [];
  const seenLexemes = new Set<string>();

  for (const chunk of chunks) {
    if (words.length >= maxWords) break;

    let pos = 0;
    const chunkLen = chunk.text.length;
    while (pos < chunkLen && words.length < maxWords) {
      const maxLen = Math.min(SENTENCE_SCAN_MAX_WINDOW, chunkLen - pos);
      let matchedLen = 0;

      for (let len = maxLen; len >= 1; len -= 1) {
        const slice = chunk.text.slice(pos, pos + len);
        const hit = resolveSliceAgainstTables(slice, tables);
        if (!hit) continue;

        matchedLen = len;
        const lexemeKey = hit.entry.normalizedTerm + "\u001F" + hit.entry.normalizedReading;
        if (!seenLexemes.has(lexemeKey)) {
          seenLexemes.add(lexemeKey);
          words.push({
            surface: slice,
            start: chunk.offset + pos,
            end: chunk.offset + pos + len,
            matchedTerm: hit.meta.matchedTerm,
            matchedReading: hit.meta.matchedReading,
            partOfSpeech: hit.meta.partOfSpeech,
            meanings: [...hit.entry.meanings],
            ...(hit.entry.englishGloss && hit.entry.englishGloss.length > 0
              ? { englishGloss: [...hit.entry.englishGloss] }
              : {}),
            jlptLevel: hit.meta.jlptLevel,
            matchType: hit.meta.matchType,
            deinflectionSteps: [...hit.meta.deinflectionSteps],
            deinflectionLabel: formatStemOutwardLabel(hit.meta.deinflectionSteps),
            alternates: hit.meta.alternates,
            packName: hit.meta.packName,
          });
        }
        break;
      }

      pos += matchedLen > 0 ? matchedLen : 1;
    }
  }

  return {
    words,
    scannedLength: scannedText.length,
    truncated,
  };
}
