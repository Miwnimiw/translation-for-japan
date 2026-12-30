import {
  ModelTranslationOutputSchema,
  OcrProofreadOutputSchema,
  VocabularyResultSchema,
  type ModelTranslationOutput,
  type OcrProofreadOutput,
  type SourceLanguageChoiceType,
  type SourceLanguageType,
  type TargetLanguageType,
  type VocabularyResultType,
} from "./schemas";

// Pure shared LLM prompt builders, JSON extraction, and Zod output normalizers.
// Shared identically by Local AI (lib/local-llm.ts) and Cloud AI (lib/cloud-llm.ts).
// Zero DOM, zero network, zero side effects.

const JAPANESE_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/;

export interface LlmChatMessage {
  role: "system" | "user";
  content: string;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tryParseJsonObject(candidate: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(candidate);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function scanBalancedJsonObject(text: string): Record<string, unknown> | null {
  let startIndex = 0;

  while (startIndex < text.length) {
    const openPos = text.indexOf("{", startIndex);
    if (openPos === -1) return null;

    let depth = 0;
    let inString = false;
    let escaped = false;
    let closePos = -1;

    for (let i = openPos; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          closePos = i;
          break;
        }
      }
    }

    if (closePos === -1) {
      return null;
    }

    const slice = text.slice(openPos, closePos + 1);
    const parsed = tryParseJsonObject(slice);
    if (parsed !== null) {
      return parsed;
    }

    startIndex = openPos + 1;
  }

  return null;
}

/**
 * Strips `<think>...</think>` blocks and Markdown code fences, then extracts
 * and parses the outermost balanced JSON object. Returns `null` if no valid
 * JSON object can be recovered.
 */
export function tryExtractJsonObject(rawText: string): Record<string, unknown> | null {
  if (typeof rawText !== "string") {
    return null;
  }

  let cleaned = rawText.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "").trim();
  const orphanCloseThink = cleaned.toLowerCase().lastIndexOf("</think>");
  if (orphanCloseThink !== -1) {
    cleaned = cleaned.slice(orphanCloseThink + "</think>".length).trim();
  }
  if (!cleaned) {
    return null;
  }

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = fenceRegex.exec(cleaned)) !== null) {
    const inner = fenceMatch[1].trim();
    if (!inner) continue;
    const direct = tryParseJsonObject(inner);
    if (direct !== null) return direct;
    const balanced = scanBalancedJsonObject(inner);
    if (balanced !== null) return balanced;
  }

  const unfenced = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  const direct = tryParseJsonObject(unfenced);
  if (direct !== null) {
    return direct;
  }

  return scanBalancedJsonObject(unfenced);
}

export function normalizeSourceLanguage(
  candidate: unknown,
  requested: SourceLanguageChoiceType,
  text: string
): SourceLanguageType {
  if (typeof candidate === "string") {
    const lower = candidate.trim().toLowerCase();
    if (lower === "japanese" || lower === "ja" || lower === "jp") return "Japanese";
    if (lower === "english" || lower === "en") return "English";
  }
  if (requested === "Japanese" || requested === "English") {
    return requested;
  }
  return JAPANESE_CHAR_RE.test(text) ? "Japanese" : "English";
}

function normalizeNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeExampleList(value: unknown): Array<{
  original: string;
  reading: string;
  translation: string;
}> {
  if (!Array.isArray(value)) return [];
  const result: Array<{ original: string; reading: string; translation: string }> = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const original = typeof item.original === "string" ? item.original.trim() : "";
    const translation = typeof item.translation === "string" ? item.translation.trim() : "";
    if (!original || !translation) continue;
    const reading = typeof item.reading === "string" ? item.reading.trim() : "";
    result.push({ original, reading, translation });
  }
  return result;
}

function normalizeKanjiBreakdown(value: unknown): Array<{
  kanji: string;
  reading: string;
  meaning: string;
}> | null {
  if (!Array.isArray(value)) return null;
  const result: Array<{ kanji: string; reading: string; meaning: string }> = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const kanji = typeof item.kanji === "string" ? item.kanji.trim() : "";
    const reading = typeof item.reading === "string" ? item.reading.trim() : "";
    const meaning = typeof item.meaning === "string" ? item.meaning.trim() : "";
    if (!kanji || !meaning) continue;
    result.push({ kanji, reading, meaning });
  }
  return result;
}

function normalizeRelatedWords(value: unknown): Array<{
  word: string;
  reading: string | null;
  meaning: string;
  kanjiBreakdown: Array<{ kanji: string; reading: string; meaning: string }> | null;
  examples: Array<{ original: string; reading: string; translation: string }> | null;
}> {
  if (!Array.isArray(value)) return [];
  const result: Array<{
    word: string;
    reading: string | null;
    meaning: string;
    kanjiBreakdown: Array<{ kanji: string; reading: string; meaning: string }> | null;
    examples: Array<{ original: string; reading: string; translation: string }> | null;
  }> = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const word = typeof item.word === "string" ? item.word.trim() : "";
    const meaning = typeof item.meaning === "string" ? item.meaning.trim() : "";
    if (!word || !meaning) continue;
    result.push({
      word,
      reading: normalizeNullableString(item.reading),
      meaning,
      kanjiBreakdown: normalizeKanjiBreakdown(item.kanjiBreakdown),
      examples: Array.isArray(item.examples) ? normalizeExampleList(item.examples) : null,
    });
  }
  return result;
}

function normalizeGrammarPoints(value: unknown): Array<{
  structure: string;
  meaning: string;
  conditions: string | null;
  examples: Array<{ original: string; reading: string; translation: string }>;
  comparison: string | null;
}> | null {
  if (!Array.isArray(value)) return null;
  const result: Array<{
    structure: string;
    meaning: string;
    conditions: string | null;
    examples: Array<{ original: string; reading: string; translation: string }>;
    comparison: string | null;
  }> = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const structure = typeof item.structure === "string" ? item.structure.trim() : "";
    const meaning = typeof item.meaning === "string" ? item.meaning.trim() : "";
    if (!structure || !meaning) continue;
    result.push({
      structure,
      meaning,
      conditions: normalizeNullableString(item.conditions),
      examples: normalizeExampleList(item.examples),
      comparison: normalizeNullableString(item.comparison),
    });
  }
  return result;
}

export function buildTranslationPromptMessages(
  trimmedText: string,
  sourceLanguage: SourceLanguageChoiceType,
  targetLanguage: TargetLanguageType,
  context?: readonly string[]
): { system: string; user: string } {
  const contextLines = (context ?? [])
    .map((line) => (typeof line === "string" ? line.trim() : ""))
    .filter((line) => line.length > 0);

  const system = [
    "You are Kotoba, a precise Japanese/English to Thai translator.",
    "Return ONLY a single valid JSON object with NO markdown fences and NO extra text.",
    'Required JSON schema: {"originalText": string, "reading": string | null, "translatedText": string, "sourceLanguage": "Japanese" | "English", "targetLanguage": "Thai"}.',
    'Rules: "translatedText" must be natural, accurate Thai. For Japanese text, provide hiragana "reading" (or null if pure kana/uncertain); for English, set "reading" to null.',
  ].join("\n");

  const userLines: string[] = [];
  if (contextLines.length > 0) {
    userLines.push("Previous context (for disambiguation only — do NOT translate this):");
    for (const line of contextLines) {
      userLines.push(`- ${line}`);
    }
    userLines.push("");
  }
  userLines.push(
    `Source language hint: ${sourceLanguage}`,
    `Target language: ${targetLanguage}`,
    `Translate this text into Thai JSON:`,
    trimmedText
  );

  return { system, user: userLines.join("\n") };
}

export function buildVocabularyPromptMessages(
  trimmedText: string,
  sourceLanguage: SourceLanguageChoiceType
): { system: string; user: string } {
  const system = [
    "You are Kotoba, a Japanese and English teacher explaining vocabulary and grammar in natural Thai.",
    "Return ONLY a single valid JSON object with NO markdown fences and NO extra commentary.",
    'Required JSON keys: {"sourceLanguage": "Japanese" | "English", "word": string, "reading": string | null, "partOfSpeech": string | null, "meaning": string[], "explanation": string, "usageNote": string | null, "kanjiBreakdown": [{"kanji": string, "reading": string, "meaning": string}] | null, "relatedWords": [{"word": string, "reading": string | null, "meaning": string}], "examples": [{"original": string, "reading": string, "translation": string}], "grammarPoints": [{"structure": string, "meaning": string, "conditions": string | null, "examples": [], "comparison": string | null}] | null, "uncertain": boolean | null}.',
    'All meanings, explanations, and translations must be written in clear Thai. "meaning" must contain at least 1 Thai meaning.',
  ].join("\n");

  const user = [
    `Source language hint: ${sourceLanguage}`,
    "Analyze and explain the following text in Thai JSON:",
    trimmedText,
  ].join("\n");

  return { system, user };
}

/**
 * Normalizes and validates raw LLM JSON output against `ModelTranslationOutputSchema`.
 */
export function parseTranslationModelJson(
  rawJson: Record<string, unknown>,
  sourceLanguage: SourceLanguageChoiceType,
  trimmedText: string
): { ok: true; data: ModelTranslationOutput } | { ok: false; error: unknown } {
  const resolvedSourceLang = normalizeSourceLanguage(
    rawJson.sourceLanguage,
    sourceLanguage,
    trimmedText
  );
  const originalText =
    typeof rawJson.originalText === "string" && rawJson.originalText.trim().length > 0
      ? rawJson.originalText.trim()
      : trimmedText;
  const translatedText =
    typeof rawJson.translatedText === "string" ? rawJson.translatedText.trim() : "";
  const reading =
    resolvedSourceLang === "English" ? null : normalizeNullableString(rawJson.reading);

  const validated = ModelTranslationOutputSchema.safeParse({
    originalText,
    reading,
    translatedText,
    sourceLanguage: resolvedSourceLang,
    targetLanguage: "Thai",
  });

  if (!validated.success) {
    return { ok: false, error: validated.error };
  }
  return { ok: true, data: validated.data };
}

/**
 * Normalizes and validates raw LLM JSON output against `VocabularyResultSchema`.
 */
export function parseVocabularyModelJson(
  rawJson: Record<string, unknown>,
  sourceLanguage: SourceLanguageChoiceType,
  trimmedText: string
): { ok: true; data: VocabularyResultType } | { ok: false; error: unknown } {
  const resolvedSourceLang = normalizeSourceLanguage(
    rawJson.sourceLanguage,
    sourceLanguage,
    trimmedText
  );
  const word =
    typeof rawJson.word === "string" && rawJson.word.trim().length > 0
      ? rawJson.word.trim()
      : trimmedText;

  let meaningList: string[] = [];
  if (Array.isArray(rawJson.meaning)) {
    meaningList = rawJson.meaning
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  } else if (typeof rawJson.meaning === "string" && rawJson.meaning.trim().length > 0) {
    meaningList = [rawJson.meaning.trim()];
  }

  const normalized = {
    sourceLanguage: resolvedSourceLang,
    word,
    reading: resolvedSourceLang === "English" ? null : normalizeNullableString(rawJson.reading),
    partOfSpeech: normalizeNullableString(rawJson.partOfSpeech),
    meaning: meaningList,
    explanation: typeof rawJson.explanation === "string" ? rawJson.explanation.trim() : "",
    usageNote: normalizeNullableString(rawJson.usageNote),
    kanjiBreakdown: normalizeKanjiBreakdown(rawJson.kanjiBreakdown),
    relatedWords: normalizeRelatedWords(rawJson.relatedWords),
    examples: normalizeExampleList(rawJson.examples),
    grammarPoints: normalizeGrammarPoints(rawJson.grammarPoints),
    uncertain: typeof rawJson.uncertain === "boolean" ? rawJson.uncertain : null,
  };

  const validated = VocabularyResultSchema.safeParse(normalized);
  if (!validated.success) {
    return { ok: false, error: validated.error };
  }
  return { ok: true, data: validated.data };
}

/**
 * Shared prompt builder for text-only AI OCR proofreading (Local AI & Cloud AI).
 * Strictly repairs OCR misreads and removes unrelated stray artifacts without translating.
 */
export function buildOcrProofreadPromptMessages(text: string): {
  system: string;
  user: string;
} {
  return {
    system: [
      "You are an OCR post-processing proofreader for Japanese and English text.",
      "Reply with ONLY a single valid JSON object (no markdown fences, no commentary).",
      'Schema: {"cleanedText": string, "changesSummary": string | null}.',
      "Rules:",
      "1. Fix ONLY obvious OCR character misreads (e.g., 食へました->食べました, 犬気->天気, コ一ヒー->コーヒー, プ口グラム->プログラム, stray spaces/broken kana) and DELETE unrelated stray noise characters from other scripts or UI borders (e.g., こんにちはจิ->こんにちは, はいจิ->はい, ありがとう▼->ありがとう).",
      "2. NEVER transliterate or convert stray Thai/foreign-script characters into Japanese Katakana or Hiragana (e.g., NEVER turn はいจิ into はいジ — always DELETE จิ completely).",
      "3. NEVER translate, paraphrase, rewrite style, summarize, or add words.",
      "4. Keep the original language (Japanese or English) and line breaks intact.",
      "5. If the text is already clean, return it unchanged and set changesSummary to null.",
      "6. If you fixed anything, set changesSummary to a very short Thai summary (<= 80 chars), e.g. 'แก้ 食へ→食べ และตัดอักขระส่วนเกิน'.",
    ].join("\n"),
    user: `Proofread and clean this OCR text without translating:\n"""\n${text}\n"""`,
  };
}

export function parseOcrProofreadModelJson(
  rawJson: Record<string, unknown>,
  fallbackText: string
): { ok: true; data: OcrProofreadOutput } | { ok: false; error: unknown } {
  const cleanedText =
    typeof rawJson.cleanedText === "string" && rawJson.cleanedText.trim().length > 0
      ? rawJson.cleanedText.trim()
      : fallbackText.trim();
  const changesSummary = normalizeNullableString(rawJson.changesSummary);

  const validated = OcrProofreadOutputSchema.safeParse({
    cleanedText,
    changesSummary,
  });
  if (!validated.success) {
    return { ok: false, error: validated.error };
  }
  return { ok: true, data: validated.data };
}
