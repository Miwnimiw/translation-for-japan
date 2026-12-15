// Pure TypeScript types for Kotoba System 6: Local Dictionary.
// Zero runtime dependencies, zero DOM/IndexedDB references.

export type DictionarySourceLanguage = "Japanese" | "English";

export type DictionaryPackLanguageScope = DictionarySourceLanguage | "mixed";

export type DictionaryJlptLevel = "N5" | "N4" | "N3" | "N2" | "N1";

export type DictionaryPackReviewStatus = "pending" | "reviewed";

export type DictionaryEntryReviewStatus = "reviewed" | "ai-unreviewed";

/**
 * Required part-of-speech compatibility constraint emitted by morphology engines.
 * - "any": exact or reading match (depth 0), compatible with any entry POS.
 * - JP verb/adj classes: "v1" (ichidan), "v5" (any godan), "v5u"/"v5k"/"v5g"/"v5s"/
 *   "v5t"/"v5n"/"v5b"/"v5m"/"v5r" (specific godan endings), "vk" (来る), "vs" (する),
 *   "adj-i" (i-adjective), "adj-na" (na-adjective).
 * - EN classes: "verb", "noun", "noun-or-verb", "adj", "adv".
 */
export type DictionaryRequiredPos =
  | "any"
  | "v1"
  | "v5"
  | "v5u"
  | "v5k"
  | "v5g"
  | "v5s"
  | "v5t"
  | "v5n"
  | "v5b"
  | "v5m"
  | "v5r"
  | "vk"
  | "vs"
  | "adj-i"
  | "adj-na"
  | "verb"
  | "noun"
  | "noun-or-verb"
  | "adj"
  | "adv";

export type DictionaryMatchType = "exact" | "reading" | "deinflected";

export interface DictionaryExample {
  original: string;
  reading: string;
  translation: string;
}

export interface DictionaryEntry {
  id: string;
  packId: string;
  sourceLanguage: DictionarySourceLanguage;
  term: string;
  normalizedTerm: string;
  reading: string | null;
  normalizedReading: string;
  partOfSpeech: string | null;
  posTags?: string[];
  meanings: string[];
  englishGloss?: string[];
  jlptLevel?: DictionaryJlptLevel | null;
  examples?: DictionaryExample[];
  frequencyRank?: number;
  reviewStatus?: DictionaryEntryReviewStatus;
}

export interface DictionaryPackMeta {
  packId: string;
  name: string;
  version: string;
  sourceLanguage: DictionaryPackLanguageScope;
  entryCount: number;
  approxBytes: number;
  license: string;
  attribution: string;
  note?: string;
  priority?: number;
  reviewStatus?: DictionaryPackReviewStatus;
  reviewedCount?: number;
  aiUnreviewedCount?: number;
  enabled: boolean;
  importedAt: number;
  isBuiltIn: boolean;
}

export interface DictionaryPackEntryInput {
  term: string;
  sourceLanguage?: DictionarySourceLanguage;
  reading?: string | null;
  partOfSpeech?: string | null;
  posTags?: string[];
  meanings?: string[];
  englishGloss?: string[];
  jlptLevel?: DictionaryJlptLevel | null;
  examples?: DictionaryExample[];
  frequencyRank?: number;
  reviewStatus?: DictionaryEntryReviewStatus;
}

export interface DictionaryPackFileHeader {
  packId: string;
  name: string;
  version: string;
  sourceLanguage: DictionaryPackLanguageScope;
  license: string;
  attribution: string;
  note?: string;
  priority?: number;
  reviewStatus?: DictionaryPackReviewStatus;
}

export interface DictionaryPackFile {
  format: "kotoba-dictionary-pack";
  version: 1;
  pack: DictionaryPackFileHeader;
  entries: DictionaryPackEntryInput[];
}

export interface DeinflectCandidate {
  term: string;
  steps: string[];
  requiredPos: DictionaryRequiredPos;
  depth: number;
}

export interface LemmaCandidate {
  term: string;
  steps: string[];
  requiredPos: DictionaryRequiredPos;
  depth: number;
}

export interface DictionaryAlternateMatch {
  matchedTerm: string;
  matchedReading: string | null;
  partOfSpeech: string | null;
  meanings: string[];
  englishGloss?: string[];
  isEnglishFallback: boolean;
  jlptLevel: DictionaryJlptLevel | null;
  deinflectionSteps?: string[];
}

export interface DictionaryHitMeta {
  matchedTerm: string;
  matchedReading: string | null;
  partOfSpeech: string | null;
  deinflectionSteps: string[];
  packId: string;
  packName: string;
  jlptLevel: DictionaryJlptLevel | null;
  isEnglishFallback: boolean;
  matchType: DictionaryMatchType;
  alternates: DictionaryAlternateMatch[];
}

export interface DictionaryLookupHit {
  entry: DictionaryEntry;
  alternates: DictionaryEntry[];
  meta: DictionaryHitMeta;
}
