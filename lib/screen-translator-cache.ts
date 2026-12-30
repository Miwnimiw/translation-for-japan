// Dedicated, isolated cache strictly for ScreenTranslator (SEPARATE from Kotoba's main
// `kotoba-translation-cache-v2` and main offline dictionary `kotoba-dict-v1`).
// Uses its own IndexedDB database (`kotoba-screen-translator-cache-v1`) with two stores:
//  1) `translations`: ScreenTranslator-only translation cache (max 2,000 entries, LRU)
//  2) `vocab`: User-approved new words discovered in ScreenTranslator History (max 5,000 words)
// Also provides a pure 0-Token unknown-word extractor against scanned dictionary ranges.

import { normalizeLookupText } from "./translation-cache";
import type { SentenceTokenMatch } from "./jp-sentence-scanner";
import type { SourceLanguage } from "./types";

export const ST_CACHE_DB_NAME = "kotoba-screen-translator-cache-v1";
export const ST_CACHE_DB_VERSION = 1;
export const ST_TRANSLATION_STORE = "translations";
export const ST_VOCAB_STORE = "vocab";
export const ST_TRANSLATION_MAX_ENTRIES = 2_000;
export const ST_VOCAB_MAX_ENTRIES = 5_000;

const LS_FALLBACK_TRANSLATIONS_KEY = "kotoba.stCache.translations.v1";
const LS_FALLBACK_VOCAB_KEY = "kotoba.stCache.vocab.v1";
const LS_DISMISSED_UNKNOWN_KEY = "kotoba.stCache.dismissedUnknown.v1";

export interface ScreenTranslatorCachedTranslation {
  key: string;
  originalText: string;
  translatedText: string;
  reading: string | null;
  sourceLanguage: SourceLanguage;
  providerLabel: string;
  updatedAt: number;
  accessedAt: number;
}

export interface ScreenTranslatorSavedVocab {
  key: string; // normalizeLookupText(term)
  term: string;
  reading: string | null;
  meaning: string;
  sourceLanguage: SourceLanguage;
  contextSentence: string | null;
  contextTranslation: string | null;
  profileName: string | null;
  savedAt: number;
}

export interface ScreenTranslatorCacheStats {
  translationCount: number;
  vocabCount: number;
}

export function buildScreenTranslatorCacheKey(params: {
  text: string;
  sourceLanguage: string;
  engineKey: string;
  context?: readonly string[];
}): string {
  const normText = normalizeLookupText(params.text);
  const normCtx = Array.isArray(params.context)
    ? params.context
        .map((c) => normalizeLookupText(c))
        .filter(Boolean)
        .join("\u001E")
    : "";
  return (
    "st1" +
    "\u001F" +
    params.engineKey.trim() +
    "\u001F" +
    params.sourceLanguage.trim() +
    "\u001F" +
    normCtx +
    "\u001F" +
    normText
  );
}

// ---------------------------------------------------------------------------
// IndexedDB Layer (with graceful localStorage / memory fallback)
// ---------------------------------------------------------------------------

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memoryTranslations = new Map<string, ScreenTranslatorCachedTranslation>();
const memoryVocab = new Map<string, ScreenTranslatorSavedVocab>();

function hasIndexedDb(): boolean {
  return typeof window !== "undefined" && typeof window.indexedDB !== "undefined";
}

function openStCacheDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(ST_CACHE_DB_NAME, ST_CACHE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(ST_TRANSLATION_STORE)) {
          const store = db.createObjectStore(ST_TRANSLATION_STORE, { keyPath: "key" });
          store.createIndex("by_accessedAt", "accessedAt", { unique: false });
        }
        if (!db.objectStoreNames.contains(ST_VOCAB_STORE)) {
          const vStore = db.createObjectStore(ST_VOCAB_STORE, { keyPath: "key" });
          vStore.createIndex("by_savedAt", "savedAt", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function readLsMap<T extends { key: string }>(lsKey: string, fallback: Map<string, T>): Map<string, T> {
  if (typeof window === "undefined") return new Map(fallback);
  try {
    const raw = window.localStorage.getItem(lsKey);
    if (!raw) return new Map(fallback);
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return new Map(fallback);
    const out = new Map<string, T>();
    for (const item of arr) {
      if (item && typeof item === "object" && typeof item.key === "string") {
        out.set(item.key, item as T);
      }
    }
    return out;
  } catch {
    return new Map(fallback);
  }
}

function writeLsMap<T extends { key: string }>(lsKey: string, map: Map<string, T>, maxItems: number): void {
  if (typeof window === "undefined") return;
  try {
    const arr = Array.from(map.values()).slice(-maxItems);
    window.localStorage.setItem(lsKey, JSON.stringify(arr));
  } catch {
    /* ignore quota */
  }
}

// ---------------------------------------------------------------------------
// ScreenTranslator-Only Translation Cache Operations
// ---------------------------------------------------------------------------

export async function getScreenTranslatorCachedTranslationAsync(
  key: string
): Promise<ScreenTranslatorCachedTranslation | null> {
  if (!key) return null;
  const db = await openStCacheDb();
  if (!db) {
    const map = readLsMap(LS_FALLBACK_TRANSLATIONS_KEY, memoryTranslations);
    const hit = map.get(key) ?? null;
    if (hit) {
      hit.accessedAt = Date.now();
      memoryTranslations.set(key, hit);
    }
    return hit;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(ST_TRANSLATION_STORE, "readwrite");
      const store = tx.objectStore(ST_TRANSLATION_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const hit = (req.result as ScreenTranslatorCachedTranslation | undefined) ?? null;
        if (hit) {
          hit.accessedAt = Date.now();
          try {
            store.put(hit);
          } catch {
            /* ignore */
          }
        }
        resolve(hit);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function setScreenTranslatorCachedTranslationAsync(
  entry: Omit<ScreenTranslatorCachedTranslation, "updatedAt" | "accessedAt">
): Promise<void> {
  const now = Date.now();
  const full: ScreenTranslatorCachedTranslation = {
    ...entry,
    updatedAt: now,
    accessedAt: now,
  };

  const db = await openStCacheDb();
  if (!db) {
    const map = readLsMap(LS_FALLBACK_TRANSLATIONS_KEY, memoryTranslations);
    map.set(full.key, full);
    while (map.size > ST_TRANSLATION_MAX_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
    memoryTranslations.clear();
    for (const [k, v] of map) memoryTranslations.set(k, v);
    writeLsMap(LS_FALLBACK_TRANSLATIONS_KEY, map, 400);
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(ST_TRANSLATION_STORE, "readwrite");
      const store = tx.objectStore(ST_TRANSLATION_STORE);
      store.put(full);

      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = countReq.result - ST_TRANSLATION_MAX_ENTRIES;
        if (excess > 0) {
          const idx = store.index("by_accessedAt");
          let deleted = 0;
          const cursorReq = idx.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (cursor && deleted < excess) {
              cursor.delete();
              deleted += 1;
              cursor.continue();
            }
          };
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearScreenTranslatorTranslationCacheAsync(): Promise<void> {
  memoryTranslations.clear();
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(LS_FALLBACK_TRANSLATIONS_KEY);
    } catch {
      /* ignore */
    }
  }
  const db = await openStCacheDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(ST_TRANSLATION_STORE, "readwrite");
      tx.objectStore(ST_TRANSLATION_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ---------------------------------------------------------------------------
// ScreenTranslator-Only Learned Vocabulary Cache Operations
// ---------------------------------------------------------------------------

export async function saveScreenTranslatorVocabAsync(input: {
  term: string;
  reading?: string | null;
  meaning: string;
  sourceLanguage: SourceLanguage;
  contextSentence?: string | null;
  contextTranslation?: string | null;
  profileName?: string | null;
}): Promise<ScreenTranslatorSavedVocab | null> {
  const term = input.term.trim();
  const meaning = input.meaning.trim();
  if (!term || !meaning) return null;

  const key = normalizeLookupText(term);
  const record: ScreenTranslatorSavedVocab = {
    key,
    term,
    reading: input.reading?.trim() ? input.reading.trim() : null,
    meaning,
    sourceLanguage: input.sourceLanguage,
    contextSentence: input.contextSentence?.trim() || null,
    contextTranslation: input.contextTranslation?.trim() || null,
    profileName: input.profileName?.trim() || null,
    savedAt: Date.now(),
  };

  const db = await openStCacheDb();
  if (!db) {
    const map = readLsMap(LS_FALLBACK_VOCAB_KEY, memoryVocab);
    map.set(key, record);
    memoryVocab.clear();
    for (const [k, v] of map) memoryVocab.set(k, v);
    writeLsMap(LS_FALLBACK_VOCAB_KEY, map, ST_VOCAB_MAX_ENTRIES);
    return record;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(ST_VOCAB_STORE, "readwrite");
      tx.objectStore(ST_VOCAB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  return record;
}

export async function lookupScreenTranslatorVocabAsync(
  rawTerm: string
): Promise<ScreenTranslatorSavedVocab | null> {
  const key = normalizeLookupText(rawTerm);
  if (!key) return null;

  const db = await openStCacheDb();
  if (!db) {
    const map = readLsMap(LS_FALLBACK_VOCAB_KEY, memoryVocab);
    return map.get(key) ?? null;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(ST_VOCAB_STORE, "readonly");
      const req = tx.objectStore(ST_VOCAB_STORE).get(key);
      req.onsuccess = () =>
        resolve((req.result as ScreenTranslatorSavedVocab | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function listScreenTranslatorVocabAsync(): Promise<ScreenTranslatorSavedVocab[]> {
  const db = await openStCacheDb();
  if (!db) {
    const map = readLsMap(LS_FALLBACK_VOCAB_KEY, memoryVocab);
    return Array.from(map.values()).sort((a, b) => b.savedAt - a.savedAt);
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(ST_VOCAB_STORE, "readonly");
      const req = tx.objectStore(ST_VOCAB_STORE).getAll();
      req.onsuccess = () => {
        const list = Array.isArray(req.result)
          ? (req.result as ScreenTranslatorSavedVocab[])
          : [];
        resolve(list.sort((a, b) => b.savedAt - a.savedAt));
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function deleteScreenTranslatorVocabAsync(key: string): Promise<void> {
  const norm = normalizeLookupText(key);
  memoryVocab.delete(norm);
  const db = await openStCacheDb();
  if (!db) {
    const map = readLsMap(LS_FALLBACK_VOCAB_KEY, memoryVocab);
    map.delete(norm);
    writeLsMap(LS_FALLBACK_VOCAB_KEY, map, ST_VOCAB_MAX_ENTRIES);
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(ST_VOCAB_STORE, "readwrite");
      tx.objectStore(ST_VOCAB_STORE).delete(norm);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearScreenTranslatorVocabAsync(): Promise<void> {
  memoryVocab.clear();
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(LS_FALLBACK_VOCAB_KEY);
    } catch {
      /* ignore */
    }
  }
  const db = await openStCacheDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(ST_VOCAB_STORE, "readwrite");
      tx.objectStore(ST_VOCAB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getScreenTranslatorCacheStatsAsync(): Promise<ScreenTranslatorCacheStats> {
  const db = await openStCacheDb();
  if (!db) {
    return {
      translationCount: readLsMap(LS_FALLBACK_TRANSLATIONS_KEY, memoryTranslations).size,
      vocabCount: readLsMap(LS_FALLBACK_VOCAB_KEY, memoryVocab).size,
    };
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([ST_TRANSLATION_STORE, ST_VOCAB_STORE], "readonly");
      let tCount = 0;
      let vCount = 0;
      const tReq = tx.objectStore(ST_TRANSLATION_STORE).count();
      const vReq = tx.objectStore(ST_VOCAB_STORE).count();
      tReq.onsuccess = () => {
        tCount = tReq.result;
      };
      vReq.onsuccess = () => {
        vCount = vReq.result;
      };
      tx.oncomplete = () => resolve({ translationCount: tCount, vocabCount: vCount });
      tx.onerror = () => resolve({ translationCount: 0, vocabCount: 0 });
    } catch {
      resolve({ translationCount: 0, vocabCount: 0 });
    }
  });
}

// ---------------------------------------------------------------------------
// Dismissed Unknown Words Persistence
// ---------------------------------------------------------------------------

export function getDismissedUnknownWords(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(LS_DISMISSED_UNKNOWN_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((s): s is string => typeof s === "string"));
  } catch {
    return new Set();
  }
}

export function dismissUnknownWord(term: string): Set<string> {
  const next = getDismissedUnknownWords();
  const norm = normalizeLookupText(term);
  if (norm) next.add(norm);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(
        LS_DISMISSED_UNKNOWN_KEY,
        JSON.stringify(Array.from(next).slice(-500))
      );
    } catch {
      /* ignore */
    }
  }
  return next;
}

// ---------------------------------------------------------------------------
// Pure 0-Token Unknown Word Extractor & Overlay Vocab Token Merger
// ---------------------------------------------------------------------------

const KANJI_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\u3005]/;
const JP_UNKNOWN_TOKEN_RE =
  /[\u3400-\u4DBF\u4E00-\u9FFF\u3005]+[\u3040-\u309F]{0,2}|[\u30A0-\u30FF\u30FC]{2,}/g;
const TRAILING_PARTICLES_RE = /[はがをにでとのもへやかねよわ]+$/;
const ONLY_PROLONGED_RE = /^[ー・]+$/;
const EN_CANDIDATE_RE = /\b[A-Za-z][A-Za-z'-]{2,}\b/g;

const EN_COMMON_STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "with", "you", "your", "are", "was", "were",
  "have", "has", "had", "not", "but", "what", "all", "can", "her", "his", "she", "him",
  "they", "them", "their", "from", "will", "would", "there", "been", "one", "out",
  "about", "who", "get", "which", "when", "make", "like", "time", "just", "know",
  "take", "into", "year", "good", "some", "could", "see", "other", "than", "then",
  "now", "look", "only", "come", "its", "over", "think", "also", "back", "after",
  "use", "two", "how", "our", "work", "first", "well", "way", "even", "new", "want",
  "because", "any", "these", "give", "day", "most", "very", "here", "where", "why",
  "let", "dont", "don't", "can't", "won't", "didn't", "doesn't", "isn't", "aren't",
  "really", "please", "thank", "thanks", "hello", "sorry", "okay", "right", "still",
]);

/**
 * Finds meaningful words in a sentence that are NOT covered by Kotoba's 228k offline dictionary
 * AND NOT yet stored in ScreenTranslator's dedicated vocab cache or dismissed list.
 */
export function extractUnknownWordsFromScan(params: {
  text: string;
  sourceLanguage: SourceLanguage;
  coveredTokens: readonly Pick<SentenceTokenMatch, "start" | "end">[];
  savedVocabKeys: ReadonlySet<string>;
  dismissedKeys?: ReadonlySet<string>;
  maxResults?: number;
}): string[] {
  const { text, sourceLanguage, coveredTokens, savedVocabKeys } = params;
  const dismissedKeys = params.dismissedKeys ?? new Set<string>();
  const maxResults = params.maxResults ?? 5;
  if (!text || !text.trim()) return [];

  const covered = new Uint8Array(text.length);
  for (const tok of coveredTokens) {
    const s = Math.max(0, tok.start);
    const e = Math.min(text.length, tok.end);
    for (let i = s; i < e; i += 1) {
      covered[i] = 1;
    }
  }

  const found: string[] = [];
  const seen = new Set<string>();

  const tryAdd = (rawCandidate: string) => {
    const trimmed = rawCandidate.trim();
    if (!trimmed) return;
    const norm = normalizeLookupText(trimmed);
    if (!norm || seen.has(norm) || savedVocabKeys.has(norm) || dismissedKeys.has(norm)) {
      return;
    }
    seen.add(norm);
    found.push(trimmed);
  };

  if (sourceLanguage === "Japanese") {
    // Collect uncovered contiguous spans
    let spanStart = -1;
    const spans: string[] = [];
    for (let i = 0; i <= text.length; i += 1) {
      const isUncovered = i < text.length && covered[i] === 0;
      if (isUncovered) {
        if (spanStart === -1) spanStart = i;
      } else if (spanStart !== -1) {
        spans.push(text.slice(spanStart, i));
        spanStart = -1;
      }
    }

    for (const span of spans) {
      JP_UNKNOWN_TOKEN_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = JP_UNKNOWN_TOKEN_RE.exec(span)) !== null) {
        let token = m[0];
        if (KANJI_RE.test(token)) {
          token = token.replace(TRAILING_PARTICLES_RE, "");
        }
        if (!token || ONLY_PROLONGED_RE.test(token)) continue;
        // Skip single-character Katakana (already excluded by regex) and meaningless 1-char marks
        if (token.length < 1) continue;
        tryAdd(token);
        if (found.length >= maxResults) return found;
      }
    }
    return found;
  }

  // English mode: surface domain/game terms (non-stopword terms >= 6 chars or mid-sentence capitalized terms)
  EN_CANDIDATE_RE.lastIndex = 0;
  let em: RegExpExecArray | null;
  while ((em = EN_CANDIDATE_RE.exec(text)) !== null) {
    const word = em[0];
    const start = em.index;
    const end = start + word.length;
    let isCovered = false;
    for (let i = start; i < end; i += 1) {
      if (covered[i] === 1) {
        isCovered = true;
        break;
      }
    }
    if (isCovered) continue;
    const lower = word.toLowerCase();
    if (EN_COMMON_STOPWORDS.has(lower)) continue;
    const isCapitalizedNonStart = start > 0 && /^[A-Z][a-z]+/.test(word);
    if (word.length >= 6 || isCapitalizedNonStart) {
      tryAdd(word);
      if (found.length >= maxResults) return found;
    }
  }
  return found;
}

/**
 * Matches ScreenTranslator's own saved vocab words onto a sentence so Floating Overlay hover
 * popups also work for user-saved ScreenTranslator words (without overwriting longer dict tokens).
 */
export function buildScreenTranslatorVocabTokens(
  text: string,
  vocabList: readonly ScreenTranslatorSavedVocab[],
  existingTokens: readonly SentenceTokenMatch[]
): SentenceTokenMatch[] {
  if (!text || vocabList.length === 0) return [...existingTokens];

  const occupied = new Uint8Array(text.length);
  for (const tok of existingTokens) {
    const s = Math.max(0, tok.start);
    const e = Math.min(text.length, tok.end);
    for (let i = s; i < e; i += 1) occupied[i] = 1;
  }

  const sortedVocab = [...vocabList]
    .filter((v) => v.term.length > 0)
    .sort((a, b) => b.term.length - a.term.length);

  const extra: SentenceTokenMatch[] = [];
  for (const v of sortedVocab) {
    let from = 0;
    while (from < text.length) {
      const idx = text.indexOf(v.term, from);
      if (idx === -1) break;
      const end = idx + v.term.length;
      let overlaps = false;
      for (let i = idx; i < end; i += 1) {
        if (occupied[i] === 1) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        for (let i = idx; i < end; i += 1) occupied[i] = 1;
        extra.push({
          surface: v.term,
          start: idx,
          end,
          matchedTerm: v.term,
          matchedReading: v.reading,
          partOfSpeech: "ศัพท์จากเกม",
          meanings: [v.meaning],
          jlptLevel: null,
          matchType: "exact",
          deinflectionSteps: [],
          deinflectionLabel: null,
          alternates: [],
          packName: "แคช ScreenTranslator",
        });
      }
      from = idx + v.term.length;
    }
  }

  return [...existingTokens, ...extra].sort((a, b) => a.start - b.start);
}
