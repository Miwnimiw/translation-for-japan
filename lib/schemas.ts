import { z } from "zod";

export const SourceLanguageEnum = z.enum(["Japanese", "English"]);
export type SourceLanguageType = z.infer<typeof SourceLanguageEnum>;

export const SourceLanguageChoiceEnum = z.enum(["Japanese", "English", "auto"]);
export type SourceLanguageChoiceType = z.infer<typeof SourceLanguageChoiceEnum>;

export const TargetLanguageEnum = z.literal("Thai");
export type TargetLanguageType = z.infer<typeof TargetLanguageEnum>;

export const TranslationTaskEnum = z.enum(["translation", "vocabulary"]);
export type TranslationTaskType = z.infer<typeof TranslationTaskEnum>;

export const MAX_TRANSLATION_TEXT_LENGTH = 4000;
export const MAX_VOCABULARY_TEXT_LENGTH = 1200;
export const MAX_CONTEXT_SENTENCES = 3;
export const MAX_CONTEXT_SENTENCE_LENGTH = 300;
export const VOCABULARY_LENGTH_ERROR_MESSAGE =
  "ข้อความสำหรับวิเคราะห์คำศัพท์และไวยากรณ์เชิงลึกต้องไม่เกิน 1,200 ตัวอักษร (แนะนำให้ลากคลุมเฉพาะประโยคที่ต้องการวิเคราะห์)";

/**
 * Request schema for POST /api/translate
 * Supports both new standard contract (sourceLanguage, targetLanguage, task, context)
 * and backward-compatible legacy payload (language).
 */
export const TranslationProviderEnum = z.enum(["gemini", "local", "cloud"]);
export const CloudProviderPresetEnum = z.enum([
  "openai",
  "openrouter",
  "groq",
  "deepseek",
  "anthropic",
  "custom",
]);
export type CloudProviderPresetType = z.infer<typeof CloudProviderPresetEnum>;
export const LocalAiRequestConfigSchema = z.object({
  baseUrl: z.string().trim().min(1),
  model: z.string().trim().min(1).max(200),
});
export const CloudAiRequestConfigSchema = z.object({
  preset: CloudProviderPresetEnum,
  model: z.string().trim().min(1, "กรุณาระบุชื่อโมเดล AI").max(200),
  baseUrl: z.string().trim().max(512).optional(),
});

export const TranslationRequestSchema = z
  .object({
    text: z
      .string()
      .trim()
      .min(1, "กรุณาป้อนข้อความที่ต้องการแปล")
      .max(
        MAX_TRANSLATION_TEXT_LENGTH,
        `ข้อความยาวเกินไป (สูงสุด ${MAX_TRANSLATION_TEXT_LENGTH} ตัวอักษร)`
      ),
    provider: TranslationProviderEnum.default("gemini"),
    localConfig: LocalAiRequestConfigSchema.optional(),
    cloudConfig: CloudAiRequestConfigSchema.optional(),
    sourceLanguage: SourceLanguageChoiceEnum.optional(),
    language: SourceLanguageChoiceEnum.optional(),
    targetLanguage: TargetLanguageEnum.optional().default("Thai"),
    task: TranslationTaskEnum.optional().default("translation"),
    context: z
      .array(z.string().trim().min(1).max(MAX_CONTEXT_SENTENCE_LENGTH))
      .max(MAX_CONTEXT_SENTENCES)
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (val.provider === "local" && !val.localConfig) {
      ctx.addIssue({ code: "custom", path: ["localConfig"], message: "กรุณาระบุการตั้งค่า Local AI" });
    }
    if (val.provider === "cloud" && !val.cloudConfig) {
      ctx.addIssue({ code: "custom", path: ["cloudConfig"], message: "กรุณาระบุการตั้งค่าผู้ให้บริการ Cloud AI" });
    }
    const effectiveTask = val.task ?? "translation";
    if (effectiveTask === "vocabulary" && val.text.length > MAX_VOCABULARY_TEXT_LENGTH) {
      ctx.addIssue({
        code: "custom",
        path: ["text"],
        message: VOCABULARY_LENGTH_ERROR_MESSAGE,
      });
    }
  })
  .transform((val) => ({
    provider: val.provider,
    localConfig: val.localConfig,
    cloudConfig: val.cloudConfig,
    text: val.text,
    sourceLanguage: (val.sourceLanguage ?? val.language ?? "auto") as SourceLanguageChoiceType,
    targetLanguage: val.targetLanguage,
    task: val.task,
    context: val.context,
  }));

export type TranslationRequestInput = z.input<typeof TranslationRequestSchema>;
export type TranslationRequest = z.infer<typeof TranslationRequestSchema>;

/**
 * Structured response from Gemini model for translation
 */
export const ModelTranslationOutputSchema = z.object({
  originalText: z.string(),
  reading: z.string().nullable().optional(),
  translatedText: z.string().min(1, "ผลลัพธ์การแปลว่างเปล่า"),
  sourceLanguage: SourceLanguageEnum,
  targetLanguage: TargetLanguageEnum.default("Thai"),
});

export type ModelTranslationOutput = z.infer<typeof ModelTranslationOutputSchema>;

/**
 * Phase 2: AI Vocabulary & Grammar Schemas
 */
export const KanjiBreakdownSchema = z.object({
  kanji: z.string(),
  reading: z.string(),
  meaning: z.string(),
});
export type KanjiBreakdownType = z.infer<typeof KanjiBreakdownSchema>;

export const ExampleSentenceSchema = z.object({
  original: z.string(),
  reading: z.string().default(""),
  translation: z.string(),
});
export type ExampleSentenceType = z.infer<typeof ExampleSentenceSchema>;

export const RelatedWordSchema = z.object({
  word: z.string(),
  reading: z.string().nullable().optional(),
  meaning: z.string(),
  kanjiBreakdown: z.array(KanjiBreakdownSchema).nullable().optional(),
  examples: z.array(ExampleSentenceSchema).nullable().optional(),
});
export type RelatedWordType = z.infer<typeof RelatedWordSchema>;

export const GrammarPointSchema = z.object({
  structure: z.string(),
  meaning: z.string(),
  conditions: z.string().nullable().optional(),
  examples: z.array(ExampleSentenceSchema).default([]),
  comparison: z.string().nullable().optional(),
});
export type GrammarPointType = z.infer<typeof GrammarPointSchema>;

export const VocabularyResultSchema = z.object({
  sourceLanguage: SourceLanguageEnum,
  word: z.string().min(1, "ไม่มีคำศัพท์"),
  reading: z.string().nullable().optional(),
  partOfSpeech: z.string().nullable().optional(),
  meaning: z.array(z.string()).min(1, "ไม่มีความหมาย"),
  explanation: z.string().default(""),
  usageNote: z.string().nullable().optional(),
  kanjiBreakdown: z.array(KanjiBreakdownSchema).nullable().optional(),
  relatedWords: z.array(RelatedWordSchema).default([]),
  examples: z.array(ExampleSentenceSchema).default([]),
  grammarPoints: z.array(GrammarPointSchema).nullable().optional(),
  uncertain: z.boolean().nullable().optional(),
});
export type VocabularyResultType = z.infer<typeof VocabularyResultSchema>;

/**
 * Standard successful response data contract
 */
export const TranslationDataSchema = z.object({
  originalText: z.string(),
  reading: z.string().nullable().optional(),
  translatedText: z.string(),
  sourceLanguage: SourceLanguageEnum,
  targetLanguage: TargetLanguageEnum,
  detectedLanguage: SourceLanguageEnum.optional(),
  vocabularyDetails: VocabularyResultSchema.optional(),
});

export type TranslationData = z.infer<typeof TranslationDataSchema>;

export const TranslationSuccessResponseSchema = z.object({
  success: z.literal(true),
  data: TranslationDataSchema,
  provider: TranslationProviderEnum.optional(),
  cloudPreset: CloudProviderPresetEnum.optional(),
  modelUsed: z.string().optional(),
  // backward-compatibility field for older components expecting { result }
  result: z.unknown().optional(),
});

export type TranslationSuccessResponse = z.infer<typeof TranslationSuccessResponseSchema>;

export const TranslationErrorResponseSchema = z.object({
  success: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export type TranslationErrorResponse = z.infer<typeof TranslationErrorResponseSchema>;

export const TranslationApiResponseSchema = z.union([
  TranslationSuccessResponseSchema,
  TranslationErrorResponseSchema,
]);

export type TranslationApiResponse = z.infer<typeof TranslationApiResponseSchema>;

export const MAX_OCR_CLEAN_TEXT_LENGTH = 2000;

export const OcrCleanRequestSchema = z
  .object({
    text: z
      .string()
      .trim()
      .min(1, "กรุณาป้อนข้อความที่ต้องการปรับแก้")
      .max(
        MAX_OCR_CLEAN_TEXT_LENGTH,
        `ข้อความยาวเกินไป (สูงสุด ${MAX_OCR_CLEAN_TEXT_LENGTH} ตัวอักษร)`
      ),
    provider: TranslationProviderEnum.default("gemini"),
    localConfig: LocalAiRequestConfigSchema.optional(),
    cloudConfig: CloudAiRequestConfigSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.provider === "local" && !val.localConfig) {
      ctx.addIssue({
        code: "custom",
        path: ["localConfig"],
        message: "กรุณาระบุการตั้งค่า Local AI",
      });
    }
    if (val.provider === "cloud" && !val.cloudConfig) {
      ctx.addIssue({
        code: "custom",
        path: ["cloudConfig"],
        message: "กรุณาระบุการตั้งค่าผู้ให้บริการ Cloud AI",
      });
    }
  });

export type OcrCleanRequest = z.infer<typeof OcrCleanRequestSchema>;

export const OcrProofreadOutputSchema = z.object({
  cleanedText: z.string().min(1, "ผลลัพธ์ข้อความว่างเปล่า"),
  changesSummary: z.string().nullable().optional(),
});

export type OcrProofreadOutput = z.infer<typeof OcrProofreadOutputSchema>;

export const FreeWebTranslatorEngineEnum = z.enum(["google-free", "bing-free"]);
export type FreeWebTranslatorEngineType = z.infer<typeof FreeWebTranslatorEngineEnum>;

export const FreeWebTranslateRequestSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "กรุณาป้อนข้อความที่ต้องการแปล")
    .max(1200, "ข้อความยาวเกินไป (สูงสุด 1,200 ตัวอักษร)"),
  engine: FreeWebTranslatorEngineEnum.default("google-free"),
  sourceLanguage: SourceLanguageChoiceEnum.default("auto"),
  glossary: z
    .array(
      z.object({
        find: z.string().min(1).max(120),
        replace: z.string().max(120),
      })
    )
    .max(40)
    .optional(),
});

export type FreeWebTranslateRequest = z.infer<typeof FreeWebTranslateRequestSchema>;
