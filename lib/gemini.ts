import { createHash } from "node:crypto";
import { GoogleGenerativeAI, SchemaType, UsageMetadata } from "@google/generative-ai";
import { SourceLanguage, TranslationResult } from "./types";
import {
  MAX_CONTEXT_SENTENCE_LENGTH,
  MAX_CONTEXT_SENTENCES,
  ModelTranslationOutput,
  ModelTranslationOutputSchema,
  SourceLanguageChoiceType,
} from "./schemas";

// Server-only. Never import this file from a "use client" component.
export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
export const DEFAULT_TIMEOUT_MS = 25000; // 25 seconds timeout

const SCHEMA_CACHE_VERSION = "scm4-v1";
const MAX_CONCURRENT_REQUESTS = 2;
const MAX_QUEUE_SIZE = 20;
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 1000;
const RETRY_JITTER_MS = 400;

export class GeminiConfigError extends Error {}
export class GeminiTimeoutError extends Error {}
export class GeminiTranslationError extends Error {}
export class GeminiRateLimitError extends Error {
  constructor(
    message = "โควตาการเรียกใช้ Gemini API เต็มชั่วคราว (Rate Limit) กรุณารอสักครู่แล้วลองใหม่อีกครั้ง"
  ) {
    super(message);
    this.name = "GeminiRateLimitError";
  }
}
export class GeminiAbortError extends Error {
  constructor(message = "คำขอถูกยกเลิกแล้ว") {
    super(message);
    this.name = "GeminiAbortError";
  }
}

export type GeminiTaskKind = "translation" | "vocabulary" | "ocr" | "status";

export interface GeminiRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  imageBuffer?: Buffer;
  context?: string[];
}

export interface GeminiTelemetrySnapshot {
  totalRequests: number;
  geminiCalls: number;
  cacheHits: number;
  inFlightDedupHits: number;
  retries: number;
  rateLimitErrors: number;
  abortedRequests: number;
  activeConcurrency: number;
  queuedRequests: number;
  promptTokens: number;
  candidateTokens: number;
  totalTokens: number;
  tasks: Record<GeminiTaskKind, number>;
}

const telemetry: GeminiTelemetrySnapshot = {
  totalRequests: 0,
  geminiCalls: 0,
  cacheHits: 0,
  inFlightDedupHits: 0,
  retries: 0,
  rateLimitErrors: 0,
  abortedRequests: 0,
  activeConcurrency: 0,
  queuedRequests: 0,
  promptTokens: 0,
  candidateTokens: 0,
  totalTokens: 0,
  tasks: {
    translation: 0,
    vocabulary: 0,
    ocr: 0,
    status: 0,
  },
};

export function recordUsageMetadata(usage?: UsageMetadata | null) {
  if (!usage) return;
  const prompt = Number(usage.promptTokenCount) || 0;
  const candidates = Number(usage.candidatesTokenCount) || 0;
  const total = Number(usage.totalTokenCount) || prompt + candidates;
  telemetry.promptTokens += prompt;
  telemetry.candidateTokens += candidates;
  telemetry.totalTokens += total;
}

export function recordStatusCheckTelemetry(options: {
  cached: boolean;
  usage?: UsageMetadata | null;
}) {
  telemetry.totalRequests += 1;
  telemetry.tasks.status += 1;
  if (options.cached) {
    telemetry.cacheHits += 1;
  } else {
    telemetry.geminiCalls += 1;
    recordUsageMetadata(options.usage);
  }
}

export function getGeminiTelemetry(): GeminiTelemetrySnapshot {
  return {
    ...telemetry,
    activeConcurrency,
    queuedRequests: waitQueue.length,
    tasks: { ...telemetry.tasks },
  };
}

export function normalizeServerText(text: string): string {
  if (!text) return "";
  return text
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

export function getApiKeyFingerprint(): string {
  const key = process.env.GEMINI_API_KEY || "";
  if (!key) return "missing";
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

function createDeterministicKey(parts: Array<string | Buffer>): string {
  const hash = createHash("sha256");
  hash.update(SCHEMA_CACHE_VERSION);
  hash.update("|");
  hash.update(getApiKeyFingerprint());
  for (const part of parts) {
    hash.update("|");
    hash.update(part);
  }
  return hash.digest("hex");
}

class BoundedLruCache<T> {
  private readonly store = new Map<string, { value: T; expiresAt: number }>();

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number
  ) {}

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    const now = Date.now();
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this.pruneExpired(now);
      if (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey !== undefined) {
          this.store.delete(oldestKey);
        }
      }
    }
    this.store.set(key, { value, expiresAt: now + this.ttlMs });
  }

  private pruneExpired(now: number): void {
    this.store.forEach((entry, k) => {
      if (now > entry.expiresAt) {
        this.store.delete(k);
      }
    });
  }
}

const translationCache = new BoundedLruCache<ModelTranslationOutput>(200, 60 * 60 * 1000);
const vocabularyCache = new BoundedLruCache<TranslationResult>(200, 60 * 60 * 1000);
const ocrCache = new BoundedLruCache<string>(50, 30 * 60 * 1000);

export function isGeminiAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof GeminiAbortError) return true;
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.name === "GeminiAbortError") return true;
    const msg = err.message.toLowerCase();
    return msg.includes("aborted") || msg.includes("aborterror");
  }
  return false;
}

export function isGeminiRateLimitError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof GeminiRateLimitError) return true;
  const status = (err as { status?: number })?.status;
  if (status === 429) return true;
  if (err instanceof Error) {
    const msg = err.message;
    const lower = msg.toLowerCase();
    return (
      msg.includes("429") ||
      msg.includes("RESOURCE_EXHAUSTED") ||
      lower.includes("quota") ||
      lower.includes("rate limit") ||
      lower.includes("too many requests")
    );
  }
  return false;
}

function isTransientServerError(err: unknown): boolean {
  if (!err || isGeminiAbortError(err) || err instanceof GeminiTimeoutError) {
    return false;
  }
  if (isGeminiRateLimitError(err)) return true;
  const status = (err as { status?: number })?.status;
  if (status === 503 || status === 502 || status === 504) return true;
  if (err instanceof Error) {
    const msg = err.message;
    const lower = msg.toLowerCase();
    return (
      msg.includes("503") ||
      msg.includes("UNAVAILABLE") ||
      lower.includes("service unavailable") ||
      lower.includes("overloaded") ||
      lower.includes("econnreset") ||
      lower.includes("etimedout") ||
      lower.includes("fetch failed")
    );
  }
  return false;
}

// -------------------------------------------------------------
// Bounded Concurrency Queue
// -------------------------------------------------------------

interface QueuedWaiter {
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

let activeConcurrency = 0;
const waitQueue: QueuedWaiter[] = [];

function releaseSlot() {
  activeConcurrency = Math.max(0, activeConcurrency - 1);
  while (waitQueue.length > 0 && activeConcurrency < MAX_CONCURRENT_REQUESTS) {
    const next = waitQueue.shift()!;
    next.cleanup();
    activeConcurrency += 1;
    let released = false;
    next.resolve(() => {
      if (released) return;
      released = true;
      releaseSlot();
    });
  }
}

function acquireConcurrencySlot(signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) {
    return Promise.reject(new GeminiAbortError());
  }

  if (activeConcurrency < MAX_CONCURRENT_REQUESTS) {
    activeConcurrency += 1;
    let released = false;
    return Promise.resolve(() => {
      if (released) return;
      released = true;
      releaseSlot();
    });
  }

  if (waitQueue.length >= MAX_QUEUE_SIZE) {
    return Promise.reject(
      new GeminiRateLimitError(
        "มีคำขอรอคิวประมวลผลจำนวนมาก กรุณารอสักครู่แล้วลองใหม่อีกครั้ง"
      )
    );
  }

  return new Promise<() => void>((resolve, reject) => {
    const onAbort = () => {
      const idx = waitQueue.indexOf(waiter);
      if (idx !== -1) {
        waitQueue.splice(idx, 1);
      }
      waiter.cleanup();
      reject(new GeminiAbortError());
    };

    const waiter: QueuedWaiter = {
      resolve,
      reject,
      cleanup: () => {
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
      },
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    waitQueue.push(waiter);
  });
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new GeminiAbortError());
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new GeminiAbortError());
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

async function runWithConcurrencyAndRetry<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal
): Promise<T> {
  const release = await acquireConcurrencySlot(signal);
  try {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (signal.aborted) {
        throw new GeminiAbortError();
      }
      try {
        telemetry.geminiCalls += 1;
        return await operation(signal);
      } catch (err) {
        if (signal.aborted || isGeminiAbortError(err)) {
          throw new GeminiAbortError();
        }
        const isRateLimit = isGeminiRateLimitError(err);
        if (isRateLimit) {
          telemetry.rateLimitErrors += 1;
        }
        if (attempt < MAX_RETRIES && isTransientServerError(err)) {
          telemetry.retries += 1;
          const delayMs =
            RETRY_BASE_DELAY_MS * Math.pow(2, attempt) +
            Math.floor(Math.random() * RETRY_JITTER_MS);
          await sleepWithSignal(delayMs, signal);
          continue;
        }
        if (isRateLimit) {
          throw new GeminiRateLimitError();
        }
        throw err;
      }
    }
    throw new GeminiTranslationError("ไม่สามารถเชื่อมต่อกับ Gemini API ได้");
  } finally {
    release();
  }
}

// -------------------------------------------------------------
// Reference-Counted In-Flight Deduplication + Cache Coordinator
// -------------------------------------------------------------

interface InFlightEntry<T> {
  promise: Promise<T>;
  sharedController: AbortController;
  subscribers: Set<symbol>;
}

const inFlightRequests = new Map<string, InFlightEntry<unknown>>();

async function executeSmartGeminiTask<T>(params: {
  task: Exclude<GeminiTaskKind, "status">;
  cacheKey: string;
  cache: BoundedLruCache<T>;
  shouldCache?: (value: T) => boolean;
  callerSignal?: AbortSignal;
  execute: (sharedSignal: AbortSignal) => Promise<T>;
}): Promise<T> {
  const { task, cacheKey, cache, shouldCache, callerSignal, execute } = params;

  telemetry.totalRequests += 1;
  telemetry.tasks[task] += 1;

  if (callerSignal?.aborted) {
    telemetry.abortedRequests += 1;
    throw new GeminiAbortError();
  }

  const cachedValue = cache.get(cacheKey);
  if (cachedValue !== undefined) {
    telemetry.cacheHits += 1;
    return cachedValue;
  }

  let inFlight = inFlightRequests.get(cacheKey) as InFlightEntry<T> | undefined;
  if (inFlight) {
    telemetry.inFlightDedupHits += 1;
  } else {
    const sharedController = new AbortController();
    const subscribers = new Set<symbol>();
    const sharedPromise = runWithConcurrencyAndRetry(
      (signal) => execute(signal),
      sharedController.signal
    )
      .then((value) => {
        if (!shouldCache || shouldCache(value)) {
          cache.set(cacheKey, value);
        }
        return value;
      })
      .finally(() => {
        inFlightRequests.delete(cacheKey);
      });

    inFlight = {
      promise: sharedPromise,
      sharedController,
      subscribers,
    };
    inFlightRequests.set(cacheKey, inFlight);
  }

  const currentInFlight = inFlight;
  const subscriberId = Symbol("gemini-subscriber");
  currentInFlight.subscribers.add(subscriberId);

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanupCallerAbort = () => {
      if (callerSignal) {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
    };

    const onCallerAbort = () => {
      if (settled) return;
      settled = true;
      cleanupCallerAbort();
      currentInFlight.subscribers.delete(subscriberId);
      telemetry.abortedRequests += 1;
      if (currentInFlight.subscribers.size === 0) {
        currentInFlight.sharedController.abort();
      }
      reject(new GeminiAbortError());
    };

    if (callerSignal) {
      if (callerSignal.aborted) {
        onCallerAbort();
        return;
      }
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }

    currentInFlight.promise.then(
      (result) => {
        if (settled) return;
        settled = true;
        cleanupCallerAbort();
        currentInFlight.subscribers.delete(subscriberId);
        resolve(result);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanupCallerAbort();
        currentInFlight.subscribers.delete(subscriberId);
        reject(err);
      }
    );
  });
}

export function getClient() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    throw new GeminiConfigError(
      "GEMINI_API_KEY is not set. Add it to .env.local and restart the dev server."
    );
  }
  return new GoogleGenerativeAI(key);
}

export function getGeminiModel(options?: {
  modelName?: string;
  systemInstruction?: string;
  generationConfig?: Record<string, unknown>;
}) {
  const genAI = getClient();
  return genAI.getGenerativeModel({
    model: options?.modelName || GEMINI_MODEL,
    systemInstruction: options?.systemInstruction,
    generationConfig: options?.generationConfig,
  });
}

/**
 * Execute an async operation with a strict timeout and AbortSignal propagation.
 */
async function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  operationName = "Gemini API",
  parentSignal?: AbortSignal
): Promise<T> {
  if (parentSignal?.aborted) {
    throw new GeminiAbortError();
  }

  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort();
  };

  if (parentSignal) {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(
        new GeminiTimeoutError(
          `การเชื่อมต่อไปยัง ${operationName} ใช้เวลานานเกินกำหนด (${timeoutMs / 1000} วินาที)`
        )
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation(controller.signal), timeoutPromise]);
  } catch (err) {
    if (timedOut) {
      throw new GeminiTimeoutError(
        `การเชื่อมต่อไปยัง ${operationName} ใช้เวลานานเกินกำหนด (${timeoutMs / 1000} วินาที)`
      );
    }
    if (parentSignal?.aborted || isGeminiAbortError(err)) {
      throw new GeminiAbortError();
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }
}

function resolveRequestOptions(
  optionsOrTimeout?: number | GeminiRequestOptions
): Required<Pick<GeminiRequestOptions, "timeoutMs">> &
  Pick<GeminiRequestOptions, "signal" | "imageBuffer" | "context"> {
  if (typeof optionsOrTimeout === "number") {
    return { timeoutMs: optionsOrTimeout };
  }
  return {
    timeoutMs: optionsOrTimeout?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    signal: optionsOrTimeout?.signal,
    imageBuffer: optionsOrTimeout?.imageBuffer,
    context: optionsOrTimeout?.context,
  };
}

function normalizeContextList(
  context: string[] | undefined,
  currentNormalizedText: string
): string[] {
  if (!Array.isArray(context) || context.length === 0) return [];
  const cleaned: string[] = [];
  for (const item of context) {
    if (typeof item !== "string") continue;
    const norm = normalizeServerText(item);
    if (!norm || norm.length > MAX_CONTEXT_SENTENCE_LENGTH) continue;
    if (norm === currentNormalizedText) continue;
    if (cleaned[cleaned.length - 1] === norm) continue;
    cleaned.push(norm);
  }
  return cleaned.slice(-MAX_CONTEXT_SENTENCES);
}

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

const translationResponseSchema = {
  type: SchemaType.OBJECT,
  properties: {
    originalText: { type: SchemaType.STRING },
    reading: {
      type: SchemaType.STRING,
      nullable: true,
      description: "For Japanese: complete context-accurate Hiragana reading (e.g. 桜 -> さくら). For English: null.",
    },
    translatedText: { type: SchemaType.STRING },
    sourceLanguage: { type: SchemaType.STRING, enum: ["Japanese", "English"] },
    targetLanguage: { type: SchemaType.STRING, enum: ["Thai"] },
  },
  required: ["originalText", "translatedText", "sourceLanguage", "targetLanguage"],
} as const;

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
  const { timeoutMs, signal, context } = resolveRequestOptions(optionsOrTimeout);
  const normalizedText = normalizeServerText(text);
  const normalizedContext = normalizeContextList(context, normalizedText);
  const cacheKey = createDeterministicKey([
    "translation",
    GEMINI_MODEL,
    sourceLanguage,
    targetLanguage,
    normalizedText,
    JSON.stringify(normalizedContext),
  ]);

  return executeSmartGeminiTask({
    task: "translation",
    cacheKey,
    cache: translationCache,
    callerSignal: signal,
    execute: async (sharedSignal) => {
      const model = getGeminiModel({
        systemInstruction: TRANSLATION_SYSTEM_INSTRUCTION,
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: translationResponseSchema as any,
          temperature: 0.2,
          maxOutputTokens: 2048,
        },
      });

      const prompt = buildTranslationPrompt(
        text,
        sourceLanguage,
        targetLanguage,
        normalizedContext
      );
      const response = await withTimeout(
        (attemptSignal) => model.generateContent(prompt, { signal: attemptSignal }),
        timeoutMs,
        "ระบบแปลภาษา Gemini",
        sharedSignal
      );

      recordUsageMetadata(response.response.usageMetadata);
      const raw = response.response.text();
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

const vocabResponseSchema = {
  type: SchemaType.OBJECT,
  properties: {
    sourceLanguage: { type: SchemaType.STRING, enum: ["Japanese", "English"] },
    word: { type: SchemaType.STRING },
    reading: { type: SchemaType.STRING, nullable: true },
    partOfSpeech: { type: SchemaType.STRING, nullable: true },
    meaning: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } },
    explanation: { type: SchemaType.STRING },
    usageNote: { type: SchemaType.STRING, nullable: true },
    uncertain: { type: SchemaType.BOOLEAN, nullable: true },
    kanjiBreakdown: {
      type: SchemaType.ARRAY,
      nullable: true,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          kanji: { type: SchemaType.STRING },
          reading: { type: SchemaType.STRING },
          meaning: { type: SchemaType.STRING },
        },
        required: ["kanji", "reading", "meaning"],
      },
    },
    relatedWords: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          word: { type: SchemaType.STRING },
          reading: { type: SchemaType.STRING, nullable: true },
          meaning: { type: SchemaType.STRING },
          kanjiBreakdown: {
            type: SchemaType.ARRAY,
            nullable: true,
            items: {
              type: SchemaType.OBJECT,
              properties: {
                kanji: { type: SchemaType.STRING },
                reading: { type: SchemaType.STRING },
                meaning: { type: SchemaType.STRING },
              },
              required: ["kanji", "reading", "meaning"],
            },
          },
          examples: {
            type: SchemaType.ARRAY,
            nullable: true,
            items: {
              type: SchemaType.OBJECT,
              properties: {
                original: { type: SchemaType.STRING },
                reading: { type: SchemaType.STRING },
                translation: { type: SchemaType.STRING },
              },
              required: ["original", "reading", "translation"],
            },
          },
        },
        required: ["word", "meaning"],
      },
    },
    examples: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          original: { type: SchemaType.STRING },
          reading: { type: SchemaType.STRING },
          translation: { type: SchemaType.STRING },
        },
        required: ["original", "reading", "translation"],
      },
    },
    grammarPoints: {
      type: SchemaType.ARRAY,
      nullable: true,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          structure: { type: SchemaType.STRING },
          meaning: { type: SchemaType.STRING },
          conditions: { type: SchemaType.STRING, nullable: true },
          comparison: { type: SchemaType.STRING, nullable: true },
          examples: {
            type: SchemaType.ARRAY,
            nullable: true,
            items: {
              type: SchemaType.OBJECT,
              properties: {
                original: { type: SchemaType.STRING },
                reading: { type: SchemaType.STRING },
                translation: { type: SchemaType.STRING },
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
} as const;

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

function parseVocabModelJson(raw: string): TranslationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GeminiTranslationError("Gemini ส่งข้อมูลกลับมาในรูปแบบที่ไม่ถูกต้อง (invalid JSON)");
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("word" in parsed) ||
    !("meaning" in parsed)
  ) {
    throw new GeminiTranslationError("Gemini ส่งข้อมูลกลับมาไม่ครบตามรูปแบบที่กำหนด");
  }

  const p = parsed as Record<string, unknown>;
  const result: TranslationResult = {
    sourceLanguage: p.sourceLanguage === "Japanese" ? "Japanese" : "English",
    word: String(p.word ?? ""),
    reading: typeof p.reading === "string" ? p.reading : null,
    partOfSpeech: typeof p.partOfSpeech === "string" ? p.partOfSpeech : null,
    meaning: Array.isArray(p.meaning) ? p.meaning.map(String) : [],
    explanation: typeof p.explanation === "string" ? p.explanation : "",
    usageNote: typeof p.usageNote === "string" ? p.usageNote : null,
    kanjiBreakdown: Array.isArray(p.kanjiBreakdown) ? (p.kanjiBreakdown as any) : undefined,
    relatedWords: Array.isArray(p.relatedWords) ? (p.relatedWords as any) : [],
    examples: Array.isArray(p.examples) ? (p.examples as any) : [],
    grammarPoints: Array.isArray(p.grammarPoints) ? (p.grammarPoints as any) : undefined,
    uncertain: Boolean(p.uncertain),
  };

  if (!result.word || result.meaning.length === 0) {
    throw new GeminiTranslationError("ผลลัพธ์จาก Gemini ไม่สมบูรณ์ ไม่มีคำศัพท์หรือความหมาย");
  }

  return result;
}

export async function translateText(
  text: string,
  language: SourceLanguage | "auto",
  optionsOrTimeout: number | GeminiRequestOptions = DEFAULT_TIMEOUT_MS
): Promise<TranslationResult> {
  const { timeoutMs, signal } = resolveRequestOptions(optionsOrTimeout);
  const normalizedText = normalizeServerText(text);
  const cacheKey = createDeterministicKey([
    "vocabulary",
    GEMINI_MODEL,
    language,
    "Thai",
    normalizedText,
  ]);

  return executeSmartGeminiTask({
    task: "vocabulary",
    cacheKey,
    cache: vocabularyCache,
    callerSignal: signal,
    execute: async (sharedSignal) => {
      const model = getGeminiModel({
        systemInstruction: VOCAB_SYSTEM_INSTRUCTION,
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: vocabResponseSchema as any,
          temperature: 0.3,
          maxOutputTokens: 4096,
        },
      });

      const prompt = buildVocabPrompt(text, language);
      const result = await withTimeout(
        (attemptSignal) => model.generateContent(prompt, { signal: attemptSignal }),
        timeoutMs,
        "ระบบอธิบายคำศัพท์ Gemini",
        sharedSignal
      );
      recordUsageMetadata(result.response.usageMetadata);
      const raw = result.response.text();
      return parseVocabModelJson(raw);
    },
  });
}

// -------------------------------------------------------------
// Phase 3: OCR Text Extraction
// -------------------------------------------------------------

export async function extractTextFromImage(
  base64Data: string,
  mimeType: string,
  optionsOrTimeout: number | GeminiRequestOptions = DEFAULT_TIMEOUT_MS
): Promise<string> {
  const { timeoutMs, signal, imageBuffer } = resolveRequestOptions(optionsOrTimeout);
  const imagePayloadHash = createHash("sha256")
    .update(imageBuffer ?? base64Data)
    .digest("hex");
  const cacheKey = createDeterministicKey([
    "ocr",
    GEMINI_MODEL,
    mimeType,
    imagePayloadHash,
  ]);

  return executeSmartGeminiTask({
    task: "ocr",
    cacheKey,
    cache: ocrCache,
    shouldCache: (text) => typeof text === "string" && text.trim().length > 0,
    callerSignal: signal,
    execute: async (sharedSignal) => {
      const model = getGeminiModel();

      const ocrSystemPrompt = `You are a precision Optical Character Recognition (OCR) engine.
Your task is to transcribe all visible text from the image region with maximum fidelity.

Rules:
1. Accurately transcribe Japanese (Kanji, Hiragana, Katakana), English, and Thai characters.
2. Preserve original line breaks, paragraph structure, spacing, and punctuation marks exactly as they appear.
3. DO NOT translate the text into Thai or any other language.
4. DO NOT summarize, correct, rephrase, or add any notes, headers, or markdown formatting fences.
5. If the image contains no readable text or is unclear, respond with an empty string. Never guess, invent, or hallucinate words.
6. Output ONLY the raw transcribed text.`;

      const result = await withTimeout(
        (attemptSignal) =>
          model.generateContent(
            [
              { text: ocrSystemPrompt },
              { inlineData: { data: base64Data, mimeType } },
            ],
            { signal: attemptSignal }
          ),
        timeoutMs,
        "ระบบ OCR Gemini",
        sharedSignal
      );

      recordUsageMetadata(result.response.usageMetadata);
      return result.response.text().trim();
    },
  });
}
