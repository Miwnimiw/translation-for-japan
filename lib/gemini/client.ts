// Server-only. Never import this file from a "use client" component.
import {
  GoogleGenAI,
  ThinkingLevel,
  type GenerateContentConfig,
  type GenerateContentResponse,
  type ThinkingConfig,
} from "@google/genai";
import {
  MAX_CONTEXT_SENTENCES,
  MAX_CONTEXT_SENTENCE_LENGTH,
} from "../schemas";
import { estimateTaskTokenBudget } from "../gemini-rate-limiter";
import {
  DEFAULT_STATUS_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  GEMINI_API_VERSION,
  GEMINI_MODEL,
  STATUS_CACHE_TTL_MS,
  GeminiAbortError,
  GeminiConfigError,
  GeminiTimeoutError,
  classifyGeminiError,
  isGeminiAbortError,
  logGeminiError,
  tryParseApiErrorJson,
  type CheckGeminiStatusOptions,
  type GeminiErrorClassification,
  type GeminiRequestOptions,
  type GeminiStatusFailureReason,
} from "./errors";
import {
  createDeterministicKey,
  getApiKeyFingerprint,
  getGeminiTelemetry,
  getObservabilityState,
  getRuntimeState,
  normalizeServerText,
  recordTerminalRequestOutcome,
  recordUsageMetadata,
  runInFlightDeduplicated,
  type GeminiTelemetrySnapshot,
} from "./runtime";

export interface GeminiStatusResult {
  connected: boolean;
  model?: string;
  reason?: GeminiStatusFailureReason;
  message?: string;
  cached: boolean;
  telemetry: GeminiTelemetrySnapshot;
}


const BLOCKED_FINISH_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "LANGUAGE",
  "PROHIBITED_CONTENT",
  "SPII",
  "BLOCKLIST",
]);

export const modelsWithoutThinkingConfig = new Set<string>();

/**
 * Resolves `thinkingConfig` for OCR calls to suppress reasoning tokens safely across model families:
 * - Gemini 2.5 models (`gemini-2.5-*`): `{ thinkingBudget: 0 }`
 * - Gemini 3+ and `-latest` aliases (e.g. `gemini-flash-lite-latest`): `{ thinkingLevel: ThinkingLevel.MINIMAL }`
 *   (Gemini 3+ / `-latest` reject `thinkingBudget: 0` with HTTP 400 INVALID_ARGUMENT, whereas
 *    `thinkingLevel: MINIMAL` succeeds with 0 thinking tokens)
 * - Legacy Gemini 1.5 / 2.0 non-thinking models: `undefined`
 * - Explicit overrides via `GEMINI_OCR_THINKING_BUDGET` or `GEMINI_OCR_THINKING_LEVEL`
 */
export function resolveOcrThinkingConfig(
  modelName: string,
  env: Record<string, string | undefined> = process.env
): ThinkingConfig | undefined {
  const normalizedModel = typeof modelName === "string" ? modelName.trim().toLowerCase() : "";
  if (normalizedModel && modelsWithoutThinkingConfig.has(normalizedModel)) {
    return undefined;
  }

  const rawLevel = env.GEMINI_OCR_THINKING_LEVEL?.trim().toUpperCase();
  if (rawLevel) {
    if (rawLevel === "NONE" || rawLevel === "OFF" || rawLevel === "DISABLED") {
      return undefined;
    }
    if (
      rawLevel === ThinkingLevel.MINIMAL ||
      rawLevel === ThinkingLevel.LOW ||
      rawLevel === ThinkingLevel.MEDIUM ||
      rawLevel === ThinkingLevel.HIGH
    ) {
      return { thinkingLevel: rawLevel as ThinkingLevel };
    }
  }

  const rawOverride = env.GEMINI_OCR_THINKING_BUDGET?.trim().toLowerCase();
  if (rawOverride !== undefined && rawOverride !== "") {
    if (rawOverride === "none" || rawOverride === "off" || rawOverride === "disabled") {
      return undefined;
    }
    const parsed = Number(rawOverride);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 24576) {
      return { thinkingBudget: parsed };
    }
  }

  // Legacy Gemini 1.5 / 2.0 models (unless explicitly a thinking variant) reject thinkingConfig
  if (
    /^gemini-(?:1\.5|2\.0)-/.test(normalizedModel) &&
    !normalizedModel.includes("thinking")
  ) {
    return undefined;
  }

  // Gemini 2.5 family uses integer thinkingBudget: 0
  if (/^gemini-2\.5-/.test(normalizedModel)) {
    return { thinkingBudget: 0 };
  }

  // Gemini 3+ and `-latest` aliases use ThinkingLevel.MINIMAL
  return { thinkingLevel: ThinkingLevel.MINIMAL };
}

/**
 * Detects HTTP 400 errors that may be caused by sending `thinkingConfig` to a model
 * that rejects it (including Google's generic HTTP 400 `INVALID_ARGUMENT`), while
 * NEVER misclassifying `API_KEY_INVALID` / auth errors as thinkingConfig errors.
 */
export function isUnsupportedThinkingConfigError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const rawStatus = (err as { status?: unknown }).status;
  const parsedJson = tryParseApiErrorJson(err);
  const innerCode =
    parsedJson && typeof parsedJson.error === "object" && parsedJson.error !== null
      ? (parsedJson.error as Record<string, unknown>).code
      : parsedJson?.code;
  const status = typeof rawStatus === "number" ? rawStatus : typeof innerCode === "number" ? innerCode : undefined;
  if (status !== undefined && status !== 400) return false;

  const lower = err.message.toLowerCase();
  if (lower.includes("api_key_invalid") || lower.includes("api key not valid")) {
    return false;
  }

  if (
    lower.includes("thinkingconfig") ||
    lower.includes("thinking_config") ||
    lower.includes("thinkingbudget") ||
    lower.includes("thinking_budget") ||
    lower.includes("thinkinglevel") ||
    lower.includes("thinking_level") ||
    lower.includes("thinking is not supported") ||
    lower.includes("budget 0 is invalid")
  ) {
    return true;
  }

  // Google frequently returns a generic 400 INVALID_ARGUMENT when thinkingConfig is rejected
  return (
    status === 400 &&
    (lower.includes("invalid_argument") || lower.includes("invalid argument"))
  );
}

/**
 * Extracts generated text from a `@google/genai` GenerateContentResponse and throws
 * a structured content-blocked error when Gemini blocks the prompt or candidate.
 */
export function extractGeneratedTextOrThrow(response: GenerateContentResponse): string {
  const blockReason = response.promptFeedback?.blockReason;
  if (typeof blockReason === "string") {
    const normalizedReason = String(blockReason);
    if (
      normalizedReason.length > 0 &&
      normalizedReason !== "BLOCKED_REASON_UNSPECIFIED" &&
      normalizedReason !== "BLOCK_REASON_UNSPECIFIED"
    ) {
      const err = new Error(`Response blocked by Gemini safety filter (${normalizedReason})`) as Error & {
        response?: unknown;
      };
      err.response = response;
      throw err;
    }
  }

  const firstFinishReason = response.candidates?.[0]?.finishReason;
  if (typeof firstFinishReason === "string" && BLOCKED_FINISH_REASONS.has(firstFinishReason)) {
    const err = new Error(`Candidate blocked by Gemini safety filter (${firstFinishReason})`) as Error & {
      response?: unknown;
    };
    err.response = response;
    throw err;
  }

  return typeof response.text === "string" ? response.text : "";
}

export function getClient() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    throw new GeminiConfigError(
      "GEMINI_API_KEY is not set. Add it to .env.local and restart the dev server."
    );
  }
  return new GoogleGenAI({ apiKey: key, apiVersion: GEMINI_API_VERSION });
}

export function getGeminiModel(options?: {
  modelName?: string;
  systemInstruction?: string;
  generationConfig?: GenerateContentConfig;
}) {
  const ai = getClient();
  const model = options?.modelName || GEMINI_MODEL;
  const baseConfig: GenerateContentConfig = {
    ...(options?.generationConfig ?? {}),
    ...(options?.systemInstruction ? { systemInstruction: options.systemInstruction } : {}),
  };

  return {
    model,
    generateContent: (
      contents: Parameters<GoogleGenAI["models"]["generateContent"]>[0]["contents"],
      requestOptions?: { signal?: AbortSignal; configOverride?: Partial<GenerateContentConfig> }
    ): Promise<GenerateContentResponse> => {
      const config: GenerateContentConfig = {
        ...baseConfig,
        ...(requestOptions?.configOverride ?? {}),
        ...(requestOptions?.signal ? { abortSignal: requestOptions.signal } : {}),
      };
      return ai.models.generateContent({
        model,
        contents,
        config,
      });
    },
  };
}

/**
 * Execute an async operation with a strict timeout and AbortSignal propagation.
 */
export async function withTimeout<T>(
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

export function resolveRequestOptions(
  optionsOrTimeout?: number | GeminiRequestOptions
): Required<Pick<GeminiRequestOptions, "timeoutMs">> &
  Pick<
    GeminiRequestOptions,
    "queueWaitMs" | "maxRateWaitMs" | "modelName" | "signal" | "imageBuffer" | "context"
  > {
  if (typeof optionsOrTimeout === "number") {
    return { timeoutMs: optionsOrTimeout };
  }
  return {
    timeoutMs: optionsOrTimeout?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    queueWaitMs: optionsOrTimeout?.queueWaitMs,
    maxRateWaitMs: optionsOrTimeout?.maxRateWaitMs,
    modelName: optionsOrTimeout?.modelName,
    signal: optionsOrTimeout?.signal,
    imageBuffer: optionsOrTimeout?.imageBuffer,
    context: optionsOrTimeout?.context,
  };
}

export function normalizeContextList(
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
// Centralized Connectivity Status Check
// -------------------------------------------------------------

function classifyStatusFailure(err: unknown): {
  reason: GeminiStatusFailureReason;
  message: string;
  classification: GeminiErrorClassification;
} {
  const classification = classifyGeminiError(err);

  switch (classification.category) {
    case "QUEUE_OVERLOADED":
      return {
        reason: "queue_overloaded",
        message: classification.userMessage,
        classification,
      };
    case "QUEUE_TIMEOUT":
    case "REQUEST_TIMEOUT":
      return {
        reason: "timeout",
        message: classification.userMessage,
        classification,
      };
    case "RATE_LIMIT_TRANSIENT":
    case "QUOTA_EXHAUSTED_DAILY":
    case "QUOTA_LIMIT_ZERO":
      return {
        reason: "rate_limited",
        message: classification.userMessage,
        classification,
      };
    case "AUTH_ERROR":
      return {
        reason:
          classification.code === "CONFIG_ERROR"
            ? classification.userMessage.includes("GEMINI_API_KEY")
              ? "missing_key"
              : "config_error"
            : "invalid_key",
        message: classification.userMessage,
        classification,
      };
    case "MODEL_NOT_FOUND":
      return {
        reason: "model_not_found",
        message: classification.userMessage,
        classification,
      };
    case "ABORTED":
      return {
        reason: "aborted",
        message: classification.userMessage,
        classification,
      };
    default:
      return {
        reason: "unreachable",
        message: classification.userMessage,
        classification,
      };
  }
}

export async function checkGeminiStatus(
  options?: CheckGeminiStatusOptions
): Promise<GeminiStatusResult> {
  const state = getRuntimeState();
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    state.statusCache = null;
    return {
      connected: false,
      reason: "missing_key",
      message: "ยังไม่ได้ระบุ GEMINI_API_KEY ใน .env.local",
      cached: false,
      telemetry: getGeminiTelemetry(),
    };
  }

  const forceRefresh = Boolean(options?.forceRefresh);
  const callerSignal = options?.signal;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS;
  const queueWaitMs = options?.queueWaitMs;
  const maxRateWaitMs = options?.maxRateWaitMs;
  const effectiveModel = options?.modelName || GEMINI_MODEL;
  const keyFingerprint = getApiKeyFingerprint();
  const now = Date.now();

  // Invalidate status cache immediately if credential or model identity changed.
  if (
    state.statusCache &&
    (state.statusCache.keyFingerprint !== keyFingerprint ||
      state.statusCache.model !== effectiveModel)
  ) {
    state.statusCache = null;
  }

  const obs = getObservabilityState(state);
  const startedAtMono = performance.now();

  state.telemetry.totalRequests += 1;
  state.telemetry.tasks.status += 1;
  obs.lifecycle.requestsReceived += 1;

  if (callerSignal?.aborted) {
    state.telemetry.abortedRequests += 1;
    recordTerminalRequestOutcome(state, {
      task: "status",
      startedAtMono,
      outcome: "aborted",
      postDispatchAbort: false,
    });
    throw new GeminiAbortError();
  }

  obs.lifecycle.cacheChecked += 1;
  if (
    !forceRefresh &&
    state.statusCache &&
    state.statusCache.keyFingerprint === keyFingerprint &&
    state.statusCache.model === effectiveModel &&
    now <= state.statusCache.expiresAt
  ) {
    state.telemetry.cacheHits += 1;
    obs.lifecycle.cacheHits += 1;
    recordTerminalRequestOutcome(state, {
      task: "status",
      startedAtMono,
      outcome: "success",
      successSource: "cache",
    });
    return {
      connected: true,
      model: effectiveModel,
      cached: true,
      telemetry: getGeminiTelemetry(effectiveModel),
    };
  }
  obs.lifecycle.cacheMisses += 1;

  const statusKey = createDeterministicKey(["status", keyFingerprint, effectiveModel]);
  const statusEstimate = estimateTaskTokenBudget({
    task: "status",
    promptText: "ping",
    maxOutputTokens: 16,
  });

  try {
    await runInFlightDeduplicated({
      task: "status",
      startedAtMono,
      cacheKey: statusKey,
      callerSignal,
      maxRetries: 0,
      queueWaitMs,
      maxRateWaitMs,
      modelName: effectiveModel,
      estimatedInputTokens: statusEstimate.estimatedInputTokens,
      onSuccess: () => {
        if (getApiKeyFingerprint() === keyFingerprint) {
          state.statusCache = {
            keyFingerprint,
            model: effectiveModel,
            expiresAt: Date.now() + STATUS_CACHE_TTL_MS,
          };
        }
      },
      execute: async (sharedSignal, reservation) => {
        // Keep the connectivity probe minimal (no optional thinkingConfig) so status checks
        // never fail due to model-specific thinking parameter changes.
        const model = getGeminiModel({
          modelName: effectiveModel,
          generationConfig: {
            maxOutputTokens: 16,
          },
        });
        reservation.markDispatched();
        const result = await withTimeout(
          (attemptSignal) => model.generateContent("ping", { signal: attemptSignal }),
          timeoutMs,
          "Gemini API status",
          sharedSignal
        );
        recordUsageMetadata(result.usageMetadata);
        reservation.reconcileActual(result.usageMetadata);
        return true;
      },
    });

    return {
      connected: true,
      model: effectiveModel,
      cached: false,
      telemetry: getGeminiTelemetry(effectiveModel),
    };
  } catch (err) {
    if (callerSignal?.aborted || err instanceof GeminiAbortError || isGeminiAbortError(err)) {
      throw new GeminiAbortError();
    }

    if (state.statusCache && state.statusCache.keyFingerprint === keyFingerprint) {
      state.statusCache = null;
    }

    const { reason, message, classification } = classifyStatusFailure(err);
    logGeminiError({ task: "status", classification });
    return {
      connected: false,
      reason,
      model: effectiveModel,
      message,
      cached: false,
      telemetry: getGeminiTelemetry(effectiveModel),
    };
  }
}

