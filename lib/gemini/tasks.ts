// Server-only. Never import this file from a "use client" component.
import { createHash } from "node:crypto";
import {
  Type,
  type GenerateContentResponse,
  type Schema,
} from "@google/genai";
import type { SourceLanguage, TranslationResult } from "../types";
import {
  ModelTranslationOutputSchema,
  OcrProofreadOutputSchema,
  VocabularyResultSchema,
  type ModelTranslationOutput,
  type OcrProofreadOutput,
  type SourceLanguageChoiceType,
} from "../schemas";
import {
  estimateTaskTokenBudget,
  estimateTextTokens,
  readQuotaConfigSafe,
} from "../gemini-rate-limiter";
import {
  DEFAULT_TIMEOUT_MS,
  GEMINI_MODEL,
  GeminiTranslationError,
  type GeminiRequestOptions,
} from "./errors";
import {
  createDeterministicKey,
  executeSmartGeminiTask,
  getRuntimeState,
  normalizeServerText,
  recordUsageMetadata,
} from "./runtime";
import {
  extractGeneratedTextOrThrow,
  getGeminiModel,
  isUnsupportedThinkingConfigError,
  modelsWithoutThinkingConfig,
  normalizeContextList,
  resolveOcrThinkingConfig,
  resolveRequestOptions,
  withTimeout,
} from "./client";

// -------------------------------------------------------------
// Phase 1: Pure Translation Core
// -------------------------------------------------------------

const TRANSLATION_SYSTEM_INSTRUCTION = `Expert Japanese/English to Thai translator.
Rules:
1. Translate accurately into smooth, natural Thai matching context and register (Keigo, Desu/Masu, casual, or English idioms/tense).
2. If sourceLanguage is "auto", detect "Japanese" or "English".
3. For Japanese: set "reading" to the complete, context-accurate Hiragana reading (e.g., 桜->さくら, 駅->えき, 今日->きょう, 今日は学校に行きます。->きょうはがっこうにいきます。), preserving punctuation/line breaks. Do not guess if uncertain.
4. For English: set "reading" to null.
5. Never return an empty translatedText.`;

const translationResponseSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    originalText: { type: Type.STRING },
    reading: {
      type: Type.STRING,
      nullable: true,
      description: "For Japanese: complete context-accurate Hiragana reading (e.g. 桜 -> さくら). For English: null.",
    },
    translatedText: { type: Type.STRING },
    sourceLanguage: { type: Type.STRING, enum: ["Japanese", "English"] },
    targetLanguage: { type: Type.STRING, enum: ["Thai"] },
  },
  required: ["originalText", "translatedText", "sourceLanguage", "targetLanguage"],
};

const TRANSLATION_SCHEMA_OVERHEAD_TOKENS = estimateTextTokens(
  JSON.stringify(translationResponseSchema)
);

function buildTranslationPrompt(
  text: string,
  sourceLanguage: SourceLanguageChoiceType,
  targetLanguage = "Thai",
  context: string[] = []
): string {
  const langHint =
    sourceLanguage === "auto"
      ? "Auto-detect sourceLanguage (Japanese or English)."
      : `sourceLanguage: "${sourceLanguage}".`;

  const contextBlock =
    context.length > 0
      ? `\nPreceding sentences (reference ONLY for pronoun, subject, speaker, and tone continuity — do NOT translate these):\n${context
          .map((line, i) => `[${i + 1}] ${line}`)
          .join("\n")}\n`
      : "";

  return `${langHint} targetLanguage: "${targetLanguage}".${contextBlock}
Translate ONLY the following text into natural Thai:
"""
${text}
"""`;
}

/**
 * Phase 1 Core Translation Function
 * Translates Japanese or English text into Thai.
 */
export async function translateCore(
  text: string,
  sourceLanguage: SourceLanguageChoiceType = "auto",
  targetLanguage: "Thai" = "Thai",
  optionsOrTimeout: number | GeminiRequestOptions = DEFAULT_TIMEOUT_MS
): Promise<ModelTranslationOutput> {
  const { timeoutMs, queueWaitMs, maxRateWaitMs, modelName, signal, context } =
    resolveRequestOptions(optionsOrTimeout);
  const effectiveModel = modelName || GEMINI_MODEL;
  const normalizedText = normalizeServerText(text);
  const normalizedContext = normalizeContextList(context, normalizedText);
  const cacheKey = createDeterministicKey([
    "translation",
    effectiveModel,
    sourceLanguage,
    targetLanguage,
    normalizedText,
    JSON.stringify(normalizedContext),
  ]);
  const prompt = buildTranslationPrompt(
    text,
    sourceLanguage,
    targetLanguage,
    normalizedContext
  );
  const tokenEstimate = estimateTaskTokenBudget({
    task: "translation",
    systemInstruction: TRANSLATION_SYSTEM_INSTRUCTION,
    promptText: prompt,
    schemaOverheadTokens: TRANSLATION_SCHEMA_OVERHEAD_TOKENS,
    maxOutputTokens: 2048,
  });

  return executeSmartGeminiTask({
    task: "translation",
    cacheKey,
    cache: getRuntimeState().translationCache,
    callerSignal: signal,
    queueWaitMs,
    maxRateWaitMs,
    modelName: effectiveModel,
    tokenEstimate,
    execute: async (sharedSignal, reservation) => {
      const model = getGeminiModel({
        modelName: effectiveModel,
        systemInstruction: TRANSLATION_SYSTEM_INSTRUCTION,
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: translationResponseSchema,
          temperature: 0.2,
          maxOutputTokens: 2048,
        },
      });

      reservation.markDispatched();
      const response = await withTimeout(
        (attemptSignal) => model.generateContent(prompt, { signal: attemptSignal }),
        timeoutMs,
        "ระบบแปลภาษา Gemini",
        sharedSignal
      );

      recordUsageMetadata(response.usageMetadata);
      reservation.reconcileActual(response.usageMetadata);
      const raw = extractGeneratedTextOrThrow(response);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new GeminiTranslationError(
          "Gemini ส่งข้อมูลกลับมาในรูปแบบที่ไม่ถูกต้อง (Invalid JSON format)"
        );
      }

      const validation = ModelTranslationOutputSchema.safeParse(parsed);
      if (!validation.success) {
        // If the model missed originalText, patch it from input
        if (parsed && typeof parsed === "object" && "translatedText" in parsed) {
          const p = parsed as Record<string, unknown>;
          const patched = {
            originalText: String(p.originalText || text),
            reading: typeof p.reading === "string" ? p.reading : null,
            translatedText: String(p.translatedText || ""),
            sourceLanguage: p.sourceLanguage === "English" ? "English" : "Japanese",
            targetLanguage: "Thai" as const,
          };
          const retryValidation = ModelTranslationOutputSchema.safeParse(patched);
          if (retryValidation.success) {
            return retryValidation.data;
          }
        }
        throw new GeminiTranslationError(
          `ข้อมูลการแปลไม่ครบถ้วน: ${validation.error.issues.map((i) => i.message).join(", ")}`
        );
      }

      return validation.data;
    },
  });
}

// -------------------------------------------------------------
// Phase 2: Vocabulary & Teacher Explanation Schema & Function
// (Preserved for compatibility and vocabulary learning)
// -------------------------------------------------------------

const VOCAB_SYSTEM_INSTRUCTION = `Expert Japanese and English teacher for Thai learners.
Rules:
- Analyze meaning IN CONTEXT (distinguish literal vs. idiomatic meaning; note register: spoken, formal, written, slang, business).
- Order multiple meanings from most common to least common.
- Japanese: give exact contextual Hiragana in "reading" (never isolated character-by-character readings if compound pronunciation differs). If a word appears mainly in compounds, note it and break down each kanji's meaning in kanjiBreakdown.
- English: include partOfSpeech, IPA in "reading" when helpful, and relatedWords.
- Provide natural native example sentences and grammarPoints (structure, Thai meaning, conditions, comparison) when applicable.
- Never fabricate readings or meanings: if unsure, set "uncertain": true and explain in Thai in "usageNote".
- Write all meanings, explanations, and notes in Thai.`;

const vocabResponseSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    sourceLanguage: { type: Type.STRING, enum: ["Japanese", "English"] },
    word: { type: Type.STRING },
    reading: { type: Type.STRING, nullable: true },
    partOfSpeech: { type: Type.STRING, nullable: true },
    meaning: { type: Type.ARRAY, items: { type: Type.STRING } },
    explanation: { type: Type.STRING },
    usageNote: { type: Type.STRING, nullable: true },
    uncertain: { type: Type.BOOLEAN, nullable: true },
    kanjiBreakdown: {
      type: Type.ARRAY,
      nullable: true,
      items: {
        type: Type.OBJECT,
        properties: {
          kanji: { type: Type.STRING },
          reading: { type: Type.STRING },
          meaning: { type: Type.STRING },
        },
        required: ["kanji", "reading", "meaning"],
      },
    },
    relatedWords: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          word: { type: Type.STRING },
          reading: { type: Type.STRING, nullable: true },
          meaning: { type: Type.STRING },
          kanjiBreakdown: {
            type: Type.ARRAY,
            nullable: true,
            items: {
              type: Type.OBJECT,
              properties: {
                kanji: { type: Type.STRING },
                reading: { type: Type.STRING },
                meaning: { type: Type.STRING },
              },
              required: ["kanji", "reading", "meaning"],
            },
          },
          examples: {
            type: Type.ARRAY,
            nullable: true,
            items: {
              type: Type.OBJECT,
              properties: {
                original: { type: Type.STRING },
                reading: { type: Type.STRING },
                translation: { type: Type.STRING },
              },
              required: ["original", "reading", "translation"],
            },
          },
        },
        required: ["word", "meaning"],
      },
    },
    examples: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          original: { type: Type.STRING },
          reading: { type: Type.STRING },
          translation: { type: Type.STRING },
        },
        required: ["original", "reading", "translation"],
      },
    },
    grammarPoints: {
      type: Type.ARRAY,
      nullable: true,
      items: {
        type: Type.OBJECT,
        properties: {
          structure: { type: Type.STRING },
          meaning: { type: Type.STRING },
          conditions: { type: Type.STRING, nullable: true },
          comparison: { type: Type.STRING, nullable: true },
          examples: {
            type: Type.ARRAY,
            nullable: true,
            items: {
              type: Type.OBJECT,
              properties: {
                original: { type: Type.STRING },
                reading: { type: Type.STRING },
                translation: { type: Type.STRING },
              },
              required: ["original", "reading", "translation"],
            },
          },
        },
        required: ["structure", "meaning"],
      },
    },
  },
  required: ["sourceLanguage", "word", "meaning", "explanation", "examples", "relatedWords"],
};

const VOCAB_SCHEMA_OVERHEAD_TOKENS = estimateTextTokens(
  JSON.stringify(vocabResponseSchema)
);

function buildVocabPrompt(text: string, language: SourceLanguage | "auto") {
  const languageHint =
    language === "auto"
      ? "Auto-detect sourceLanguage (Japanese or English)."
      : `sourceLanguage: "${language}".`;

  return `${languageHint}
Explain the input text for a Thai learner. If it is a sentence, set "word" to the sentence, provide its full reading (for Japanese), and populate "relatedWords" with 2-5 key vocabulary items from the sentence (with reading, meaning, and kanjiBreakdown).
Input:
"""
${text}
"""`;
}

function normalizeVocabPayloadForSchema(
  raw: Record<string, unknown>
): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...raw };

  // Trim string word & meaning entries while preserving non-string values
  // so VocabularyResultSchema.safeParse catches type mismatches strictly.
  if (typeof raw.word === "string") {
    normalized.word = raw.word.trim();
  }
  if (
    Array.isArray(raw.meaning) &&
    raw.meaning.every((item) => typeof item === "string")
  ) {
    normalized.meaning = raw.meaning
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  // Gemini's vocabResponseSchema marks grammarPoints[].examples as nullable,
  // whereas GrammarPointSchema.examples uses `.default([])` (undefined only).
  if (raw.relatedWords === null) {
    normalized.relatedWords = undefined;
  }
  if (raw.examples === null) {
    normalized.examples = undefined;
  }
  if (Array.isArray(raw.grammarPoints)) {
    normalized.grammarPoints = raw.grammarPoints.map((item) => {
      if (typeof item === "object" && item !== null && !Array.isArray(item)) {
        const record = item as Record<string, unknown>;
        if (record.examples === null) {
          return { ...record, examples: [] };
        }
      }
      return item;
    });
  }

  return normalized;
}

export function parseVocabModelJson(raw: string): TranslationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GeminiTranslationError(
      "Gemini ส่งข้อมูลกลับมาในรูปแบบที่ไม่ถูกต้อง (invalid JSON)"
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new GeminiTranslationError(
      "Gemini ส่งข้อมูลกลับมาในรูปแบบที่ไม่ถูกต้อง (คาดหวัง JSON object)"
    );
  }

  const candidate = normalizeVocabPayloadForSchema(parsed as Record<string, unknown>);
  const validation = VocabularyResultSchema.safeParse(candidate);
  if (!validation.success) {
    const issueSummary = validation.error.issues
      .map((issue) => {
        const pathLabel = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
        return `${pathLabel}${issue.message}`;
      })
      .join(", ");
    throw new GeminiTranslationError(
      `ผลลัพธ์คำศัพท์จาก Gemini ไม่ตรงตามรูปแบบที่กำหนด (${issueSummary})`
    );
  }

  const data = validation.data;
  return {
    sourceLanguage: data.sourceLanguage,
    word: data.word,
    reading: data.reading ?? null,
    partOfSpeech: data.partOfSpeech ?? null,
    meaning: data.meaning,
    explanation: data.explanation,
    usageNote: data.usageNote ?? null,
    kanjiBreakdown: data.kanjiBreakdown ?? undefined,
    relatedWords: data.relatedWords,
    examples: data.examples,
    grammarPoints: data.grammarPoints ?? undefined,
    uncertain: Boolean(data.uncertain),
  };
}

export async function translateText(
  text: string,
  language: SourceLanguage | "auto",
  optionsOrTimeout: number | GeminiRequestOptions = DEFAULT_TIMEOUT_MS
): Promise<TranslationResult> {
  const { timeoutMs, queueWaitMs, maxRateWaitMs, modelName, signal } =
    resolveRequestOptions(optionsOrTimeout);
  const effectiveModel = modelName || GEMINI_MODEL;
  const normalizedText = normalizeServerText(text);
  const cacheKey = createDeterministicKey([
    "vocabulary",
    effectiveModel,
    language,
    "Thai",
    normalizedText,
  ]);
  const prompt = buildVocabPrompt(text, language);
  const tokenEstimate = estimateTaskTokenBudget({
    task: "vocabulary",
    systemInstruction: VOCAB_SYSTEM_INSTRUCTION,
    promptText: prompt,
    schemaOverheadTokens: VOCAB_SCHEMA_OVERHEAD_TOKENS,
    maxOutputTokens: 4096,
  });

  return executeSmartGeminiTask({
    task: "vocabulary",
    cacheKey,
    cache: getRuntimeState().vocabularyCache,
    callerSignal: signal,
    queueWaitMs,
    maxRateWaitMs,
    modelName: effectiveModel,
    tokenEstimate,
    execute: async (sharedSignal, reservation) => {
      const model = getGeminiModel({
        modelName: effectiveModel,
        systemInstruction: VOCAB_SYSTEM_INSTRUCTION,
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: vocabResponseSchema,
          temperature: 0.3,
          maxOutputTokens: 4096,
        },
      });

      reservation.markDispatched();
      const result = await withTimeout(
        (attemptSignal) => model.generateContent(prompt, { signal: attemptSignal }),
        timeoutMs,
        "ระบบอธิบายคำศัพท์ Gemini",
        sharedSignal
      );
      recordUsageMetadata(result.usageMetadata);
      reservation.reconcileActual(result.usageMetadata);
      const raw = extractGeneratedTextOrThrow(result);
      return parseVocabModelJson(raw);
    },
  });
}

// -------------------------------------------------------------
// Phase 3: OCR Text Extraction
// -------------------------------------------------------------

const OCR_PIPELINE_VERSION = "ocr-v4";
const OCR_MAX_OUTPUT_TOKENS = 1024;
const OCR_USER_PROMPT = "Transcribe all visible text.";

const OCR_SYSTEM_INSTRUCTION = `Precision OCR. Output ONLY raw visible text.
- Accurately transcribe Japanese, English, and Thai; preserve line breaks, spacing, and punctuation.
- Keep exact small vs full kana (ゃゅょっぁぃぅぇぉ vs やゆよつあいうえお), ゛/゜, ー, and 、/。.
- Never translate, summarize, add notes, or use markdown fences.
- If no legible text exists, output an empty string; never guess.`;

export async function extractTextFromImage(
  base64Data: string,
  mimeType: string,
  optionsOrTimeout: number | GeminiRequestOptions = DEFAULT_TIMEOUT_MS
): Promise<string> {
  const { timeoutMs, queueWaitMs, maxRateWaitMs, modelName, signal, imageBuffer } =
    resolveRequestOptions(optionsOrTimeout);
  const effectiveModel = modelName || GEMINI_MODEL;
  const imagePayloadHash = createHash("sha256")
    .update(imageBuffer ?? base64Data)
    .digest("hex");
  const cacheKey = createDeterministicKey([
    "ocr",
    OCR_PIPELINE_VERSION,
    effectiveModel,
    mimeType,
    imagePayloadHash,
  ]);
  const safeQuotaConfig = readQuotaConfigSafe();
  const tokenEstimate = estimateTaskTokenBudget({
    task: "ocr",
    systemInstruction: OCR_SYSTEM_INSTRUCTION,
    promptText: OCR_USER_PROMPT,
    maxOutputTokens: OCR_MAX_OUTPUT_TOKENS,
    imageBuffer,
    base64Data,
    ocrFallbackInputTokens: safeQuotaConfig?.ocrFallbackInputTokens ?? null,
  });

  return executeSmartGeminiTask({
    task: "ocr",
    cacheKey,
    cache: getRuntimeState().ocrCache,
    shouldCache: (text) => typeof text === "string" && text.trim().length > 0,
    callerSignal: signal,
    queueWaitMs,
    maxRateWaitMs,
    modelName: effectiveModel,
    tokenEstimate,
    execute: async (sharedSignal, reservation) => {
      const thinkingConfig = resolveOcrThinkingConfig(effectiveModel);
      const model = getGeminiModel({
        modelName: effectiveModel,
        systemInstruction: OCR_SYSTEM_INSTRUCTION,
        generationConfig: {
          temperature: 0,
          maxOutputTokens: OCR_MAX_OUTPUT_TOKENS,
          ...(thinkingConfig ? { thinkingConfig } : {}),
        },
      });

      const contents = [
        { text: OCR_USER_PROMPT },
        { inlineData: { data: base64Data, mimeType } },
      ];

      reservation.markDispatched();
      let result: GenerateContentResponse;
      try {
        result = await withTimeout(
          (attemptSignal) => model.generateContent(contents, { signal: attemptSignal }),
          timeoutMs,
          "ระบบ OCR Gemini",
          sharedSignal
        );
      } catch (err) {
        if (thinkingConfig && isUnsupportedThinkingConfigError(err)) {
          modelsWithoutThinkingConfig.add(effectiveModel.trim().toLowerCase());
          result = await withTimeout(
            (attemptSignal) =>
              model.generateContent(contents, {
                signal: attemptSignal,
                configOverride: { thinkingConfig: undefined },
              }),
            timeoutMs,
            "ระบบ OCR Gemini",
            sharedSignal
          );
        } else {
          throw err;
        }
      }

      recordUsageMetadata(result.usageMetadata);
      reservation.reconcileActual(result.usageMetadata);
      return extractGeneratedTextOrThrow(result).trim();
    },
  });
}

// -------------------------------------------------------------
// Phase 4: Text-Only OCR Proofreading (Low-Token AI Fix)
// -------------------------------------------------------------

const OCR_PROOFREAD_SYSTEM_INSTRUCTION = `Precision OCR proofreader for Japanese and English text.
Rules:
1. Fix ONLY obvious OCR character misreads (e.g., 食へました->食べました, 犬気->天気, コ一ヒー->コーヒー, プ口グラム->プログラム) and DELETE unrelated stray foreign-script characters or UI border noise (e.g., こんにちはจิ->こんにちは, はいจิ->はい, ありがとう▼->ありがとう).
2. NEVER transliterate or convert stray Thai/foreign-script characters into Japanese Katakana or Hiragana (e.g., NEVER turn はいจิ into はいジ — always DELETE จิ completely).
3. NEVER translate, paraphrase, summarize, or add new content.
4. Preserve the original language and line breaks.
5. If no fix is needed, return the text unchanged and set changesSummary to null.
6. If changed, set changesSummary to a very short Thai summary (<= 80 chars).`;

const ocrProofreadResponseSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    cleanedText: { type: Type.STRING },
    changesSummary: {
      type: Type.STRING,
      nullable: true,
      description: "Very short Thai summary of OCR fixes made, or null if unchanged.",
    },
  },
  required: ["cleanedText"],
};

const OCR_PROOFREAD_SCHEMA_OVERHEAD_TOKENS = estimateTextTokens(
  JSON.stringify(ocrProofreadResponseSchema)
);

export async function proofreadOcrText(
  text: string,
  optionsOrTimeout: number | GeminiRequestOptions = DEFAULT_TIMEOUT_MS
): Promise<OcrProofreadOutput> {
  const { timeoutMs, queueWaitMs, maxRateWaitMs, modelName, signal } =
    resolveRequestOptions(optionsOrTimeout);
  const effectiveModel = modelName || GEMINI_MODEL;
  const normalizedText = normalizeServerText(text);
  const prompt = `Proofread and clean this OCR text without translating:\n"""\n${normalizedText}\n"""`;

  const cacheKey = createDeterministicKey([
    "ocr-proofread-v1",
    effectiveModel,
    normalizedText,
  ]);
  const tokenEstimate = estimateTaskTokenBudget({
    task: "ocr",
    systemInstruction: OCR_PROOFREAD_SYSTEM_INSTRUCTION,
    promptText: prompt,
    schemaOverheadTokens: OCR_PROOFREAD_SCHEMA_OVERHEAD_TOKENS,
  });

  const rawJson = await executeSmartGeminiTask<string>({
    task: "ocr",
    cacheKey,
    cache: getRuntimeState().ocrCache,
    shouldCache: (val) => typeof val === "string" && val.length > 0,
    callerSignal: signal,
    queueWaitMs,
    maxRateWaitMs,
    modelName: effectiveModel,
    tokenEstimate,
    execute: async (sharedSignal, reservation) => {
      const thinkingConfig = resolveOcrThinkingConfig(effectiveModel);
      const model = getGeminiModel({
        modelName: effectiveModel,
        systemInstruction: OCR_PROOFREAD_SYSTEM_INSTRUCTION,
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: ocrProofreadResponseSchema,
          temperature: 0,
          maxOutputTokens: 1024,
          ...(thinkingConfig ? { thinkingConfig } : {}),
        },
      });

      reservation.markDispatched();
      let result: GenerateContentResponse;
      try {
        result = await withTimeout(
          (attemptSignal) => model.generateContent(prompt, { signal: attemptSignal }),
          timeoutMs,
          "ระบบตรวจแก้ข้อความ OCR Gemini",
          sharedSignal
        );
      } catch (err) {
        if (thinkingConfig && isUnsupportedThinkingConfigError(err)) {
          modelsWithoutThinkingConfig.add(effectiveModel.trim().toLowerCase());
          result = await withTimeout(
            (attemptSignal) =>
              model.generateContent(prompt, {
                signal: attemptSignal,
                configOverride: { thinkingConfig: undefined },
              }),
            timeoutMs,
            "ระบบตรวจแก้ข้อความ OCR Gemini",
            sharedSignal
          );
        } else {
          throw err;
        }
      }

      recordUsageMetadata(result.usageMetadata);
      reservation.reconcileActual(result.usageMetadata);
      const raw = extractGeneratedTextOrThrow(result);

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw);
      } catch {
        throw new GeminiTranslationError(
          "ระบบไม่สามารถแปลงผลลัพธ์การตรวจแก้ข้อความได้ กรุณาลองใหม่อีกครั้ง"
        );
      }

      const validated = OcrProofreadOutputSchema.safeParse(parsedJson);
      if (!validated.success) {
        throw new GeminiTranslationError(
          "ผลลัพธ์การตรวจแก้ข้อความไม่สมบูรณ์ กรุณาลองใหม่อีกครั้ง"
        );
      }
      return JSON.stringify({
        cleanedText: validated.data.cleanedText.trim() || normalizedText,
        changesSummary: validated.data.changesSummary?.trim() || null,
      });
    },
  });

  const cachedParsed = JSON.parse(rawJson) as OcrProofreadOutput;
  return {
    cleanedText: cachedParsed.cleanedText?.trim() || normalizedText,
    changesSummary: cachedParsed.changesSummary?.trim() || null,
  };
}

