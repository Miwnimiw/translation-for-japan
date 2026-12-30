import {
  type ModelTranslationOutput,
  type OcrProofreadOutput,
  type SourceLanguageChoiceType,
  type TargetLanguageType,
  type VocabularyResultType,
} from "./schemas";
import {
  buildOcrProofreadPromptMessages,
  buildTranslationPromptMessages,
  buildVocabularyPromptMessages,
  isPlainObject,
  parseOcrProofreadModelJson,
  parseTranslationModelJson,
  parseVocabularyModelJson,
  tryExtractJsonObject,
} from "./llm-response-parser";

// Loopback-only OpenAI-compatible client for Pillar 3: Local AI Zero-Token Mode
// (Ollama / LM Studio on http://127.0.0.1:<port> or http://localhost:<port>).
// Zero external dependencies; uses native fetch() and existing Zod schemas.

export const DEFAULT_MODELS_TIMEOUT_MS = 4_000;
export const DEFAULT_CHAT_TIMEOUT_MS = 60_000;
const MAX_ERROR_BODY_SNIPPET_CHARS = 512;

export type LocalLlmErrorCode =
  | "LOCAL_AI_INVALID_URL"
  | "LOCAL_AI_OFFLINE"
  | "LOCAL_AI_TIMEOUT"
  | "LOCAL_AI_MODEL_NOT_FOUND"
  | "LOCAL_AI_INVALID_JSON"
  | "LOCAL_AI_ABORTED";

export interface LocalLlmErrorClassification {
  code: LocalLlmErrorCode;
  httpStatus: number;
  userMessage: string;
}

const LOCAL_LLM_ERROR_TABLE: Record<LocalLlmErrorCode, LocalLlmErrorClassification> = {
  LOCAL_AI_INVALID_URL: {
    code: "LOCAL_AI_INVALID_URL",
    httpStatus: 400,
    userMessage:
      "URL ของ Local AI ไม่ถูกต้อง (รองรับเฉพาะ http://127.0.0.1:<port> หรือ http://localhost:<port> เท่านั้น)",
  },
  LOCAL_AI_OFFLINE: {
    code: "LOCAL_AI_OFFLINE",
    httpStatus: 503,
    userMessage:
      "ไม่สามารถเชื่อมต่อ Local AI (Ollama / LM Studio) ได้ กรุณาตรวจสอบว่าเปิดโปรแกรมและเซิร์ฟเวอร์ในเครื่องอยู่",
  },
  LOCAL_AI_TIMEOUT: {
    code: "LOCAL_AI_TIMEOUT",
    httpStatus: 504,
    userMessage:
      "Local AI ตอบสนองช้าเกินกำหนด (โมเดลอาจกำลังโหลดเข้าหน่วยความจำหรือเครื่องทำงานหนัก)",
  },
  LOCAL_AI_MODEL_NOT_FOUND: {
    code: "LOCAL_AI_MODEL_NOT_FOUND",
    httpStatus: 404,
    userMessage:
      "ไม่พบโมเดลที่เลือกใน Ollama / LM Studio กรุณากดโหลดรายชื่อโมเดลใหม่ในหน้า Settings",
  },
  LOCAL_AI_INVALID_JSON: {
    code: "LOCAL_AI_INVALID_JSON",
    httpStatus: 502,
    userMessage:
      "โมเดลในเครื่องตอบกลับไม่ตรงรูปแบบ JSON ที่รองรับ แนะนำให้ลองโมเดลขนาดใหญ่ขึ้นหรือแปลด้วย Gemini",
  },
  LOCAL_AI_ABORTED: {
    code: "LOCAL_AI_ABORTED",
    httpStatus: 499,
    userMessage: "คำขอถูกยกเลิกแล้ว",
  },
};

export class LocalLlmError extends Error {
  readonly code: LocalLlmErrorCode;
  readonly httpStatus: number;
  readonly userMessage: string;

  constructor(code: LocalLlmErrorCode, cause?: unknown) {
    const info = LOCAL_LLM_ERROR_TABLE[code];
    super(info.userMessage);
    this.name = "LocalLlmError";
    this.code = info.code;
    this.httpStatus = info.httpStatus;
    this.userMessage = info.userMessage;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

export interface LocalAiConfig {
  baseUrl: string;
  model: string;
}

export interface LocalLlmRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface LocalLlmTranslateOptions extends LocalLlmRequestOptions {
  context?: readonly string[];
}

const STRICT_LOOPBACK_ENDPOINT_RE = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})\/?$/i;
const CONTROL_OR_WHITESPACE_RE = /[\u0000-\u0020\u007F\\]/;

function isLocalLlmErrorCode(value: unknown): value is LocalLlmErrorCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(LOCAL_LLM_ERROR_TABLE, value);
}

/**
 * Classifies any thrown error from Local AI requests into a deterministic
 * status code and Thai user-facing message without leaking raw server details.
 */
export function classifyLocalLlmError(err: unknown): LocalLlmErrorClassification {
  if (err instanceof LocalLlmError) {
    return { ...LOCAL_LLM_ERROR_TABLE[err.code] };
  }
  if (typeof err === "object" && err !== null) {
    const record = err as { name?: unknown; code?: unknown };
    if (record.name === "LocalLlmError" && isLocalLlmErrorCode(record.code)) {
      return { ...LOCAL_LLM_ERROR_TABLE[record.code] };
    }
    if (record.name === "AbortError") {
      return { ...LOCAL_LLM_ERROR_TABLE.LOCAL_AI_ABORTED };
    }
    if (record.name === "TimeoutError") {
      return { ...LOCAL_LLM_ERROR_TABLE.LOCAL_AI_TIMEOUT };
    }
  }
  return { ...LOCAL_LLM_ERROR_TABLE.LOCAL_AI_OFFLINE };
}

/**
 * Validates and canonicalizes a Local AI endpoint URL.
 * Strictly allows ONLY `http://127.0.0.1:<port>` or `http://localhost:<port>`
 * with an explicit port in 1..65535 and no credentials, query, fragment, or subpath.
 */
export function validateLocalEndpointUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    throw new LocalLlmError("LOCAL_AI_INVALID_URL");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_OR_WHITESPACE_RE.test(trimmed)) {
    throw new LocalLlmError("LOCAL_AI_INVALID_URL");
  }
  if (trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("@")) {
    throw new LocalLlmError("LOCAL_AI_INVALID_URL");
  }

  const match = STRICT_LOOPBACK_ENDPOINT_RE.exec(trimmed);
  if (!match) {
    throw new LocalLlmError("LOCAL_AI_INVALID_URL");
  }

  const host = match[1].toLowerCase();
  const rawPort = match[2];
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || String(port) !== rawPort) {
    throw new LocalLlmError("LOCAL_AI_INVALID_URL");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new LocalLlmError("LOCAL_AI_INVALID_URL");
  }

  if (
    parsed.protocol !== "http:" ||
    (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    (parsed.pathname !== "" && parsed.pathname !== "/")
  ) {
    throw new LocalLlmError("LOCAL_AI_INVALID_URL");
  }

  return `http://${host}:${port}`;
}

/**
 * Strips `<think>...</think>` blocks and Markdown code fences, then extracts
 * and parses the outermost balanced JSON object. Throws `LOCAL_AI_INVALID_JSON`
 * if no valid JSON object can be recovered.
 */
export function extractJsonPayload(rawText: string): Record<string, unknown> {
  const parsed = tryExtractJsonObject(rawText);
  if (parsed === null) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
  }
  return parsed;
}

function normalizeTimeoutMs(raw: number | undefined, fallback: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return fallback;
}

async function fetchLocalJson(
  url: string,
  init: Omit<RequestInit, "redirect" | "signal">,
  options: {
    signal?: AbortSignal;
    timeoutMs: number;
    treatNotFoundAsMissingModel: boolean;
  }
): Promise<unknown> {
  if (options.signal?.aborted) {
    throw new LocalLlmError("LOCAL_AI_ABORTED");
  }

  const controller = new AbortController();
  let abortReason: "user" | "timeout" | null = null;

  const onExternalAbort = () => {
    abortReason = "user";
    controller.abort();
  };

  if (options.signal) {
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    abortReason = "timeout";
    controller.abort();
  }, options.timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        redirect: "error",
        signal: controller.signal,
      });
    } catch (err) {
      if (abortReason === "user" || options.signal?.aborted) {
        throw new LocalLlmError("LOCAL_AI_ABORTED", err);
      }
      if (abortReason === "timeout") {
        throw new LocalLlmError("LOCAL_AI_TIMEOUT", err);
      }
      throw new LocalLlmError("LOCAL_AI_OFFLINE", err);
    }

    if (!response.ok) {
      let bodySnippet = "";
      try {
        bodySnippet = (await response.text()).slice(0, MAX_ERROR_BODY_SNIPPET_CHARS).toLowerCase();
      } catch (err) {
        if (abortReason === "user" || options.signal?.aborted) {
          throw new LocalLlmError("LOCAL_AI_ABORTED", err);
        }
        if (abortReason === "timeout") {
          throw new LocalLlmError("LOCAL_AI_TIMEOUT", err);
        }
      }

      if (response.status === 408 || response.status === 504) {
        throw new LocalLlmError("LOCAL_AI_TIMEOUT");
      }

      if (
        options.treatNotFoundAsMissingModel &&
        (response.status === 404 ||
          (response.status === 400 &&
            bodySnippet.includes("model") &&
            (bodySnippet.includes("not found") ||
              bodySnippet.includes("does not exist") ||
              bodySnippet.includes("unknown"))))
      ) {
        throw new LocalLlmError("LOCAL_AI_MODEL_NOT_FOUND");
      }

      throw new LocalLlmError("LOCAL_AI_OFFLINE");
    }

    let rawBody: string;
    try {
      rawBody = await response.text();
    } catch (err) {
      if (abortReason === "user" || options.signal?.aborted) {
        throw new LocalLlmError("LOCAL_AI_ABORTED", err);
      }
      if (abortReason === "timeout") {
        throw new LocalLlmError("LOCAL_AI_TIMEOUT", err);
      }
      throw new LocalLlmError("LOCAL_AI_OFFLINE", err);
    }

    try {
      return JSON.parse(rawBody);
    } catch (err) {
      throw new LocalLlmError("LOCAL_AI_INVALID_JSON", err);
    }
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Queries `GET <baseUrl>/v1/models` on a validated loopback endpoint and returns
 * deduplicated, sorted model IDs.
 */
export async function listLocalModels(
  baseUrl: string,
  options?: LocalLlmRequestOptions
): Promise<string[]> {
  const canonicalBaseUrl = validateLocalEndpointUrl(baseUrl);
  const timeoutMs = normalizeTimeoutMs(options?.timeoutMs, DEFAULT_MODELS_TIMEOUT_MS);

  const payload = await fetchLocalJson(
    `${canonicalBaseUrl}/v1/models`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
    },
    {
      signal: options?.signal,
      timeoutMs,
      treatNotFoundAsMissingModel: false,
    }
  );

  if (!isPlainObject(payload)) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
  }

  const rawList = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.models)
      ? payload.models
      : null;

  if (!rawList) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
  }

  const uniqueIds = new Set<string>();
  for (const item of rawList) {
    if (!isPlainObject(item)) continue;
    const candidate =
      typeof item.id === "string"
        ? item.id.trim()
        : typeof item.name === "string"
          ? item.name.trim()
          : "";
    if (candidate) {
      uniqueIds.add(candidate);
    }
  }

  return Array.from(uniqueIds).sort((a, b) => a.localeCompare(b));
}

function extractChatCompletionText(payload: unknown): string {
  if (!isPlainObject(payload) || !Array.isArray(payload.choices) || payload.choices.length === 0) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
  }
  const firstChoice = payload.choices[0];
  if (!isPlainObject(firstChoice) || !isPlainObject(firstChoice.message)) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
  }
  const content = firstChoice.message.content;
  if (typeof content === "string") {
    if (!content.trim()) throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
    return content;
  }
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => {
        if (typeof part === "string") return part;
        if (isPlainObject(part) && typeof part.text === "string") return part.text;
        return "";
      })
      .join("")
      .trim();
    if (!joined) throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
    return joined;
  }
  throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
}

async function requestLocalChatCompletion(
  config: LocalAiConfig,
  messages: Array<{ role: "system" | "user"; content: string }>,
  options?: LocalLlmRequestOptions
): Promise<string> {
  const canonicalBaseUrl = validateLocalEndpointUrl(config?.baseUrl);
  const model = typeof config?.model === "string" ? config.model.trim() : "";
  if (!model) {
    throw new LocalLlmError("LOCAL_AI_MODEL_NOT_FOUND");
  }

  const timeoutMs = normalizeTimeoutMs(options?.timeoutMs, DEFAULT_CHAT_TIMEOUT_MS);
  const payload = await fetchLocalJson(
    `${canonicalBaseUrl}/v1/chat/completions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        stream: false,
        messages,
      }),
    },
    {
      signal: options?.signal,
      timeoutMs,
      treatNotFoundAsMissingModel: true,
    }
  );

  return extractChatCompletionText(payload);
}

/**
 * Translates text into natural Thai using a loopback OpenAI-compatible Local AI
 * endpoint and validates the result strictly against `ModelTranslationOutputSchema`.
 */
export async function translateCoreLocal(
  text: string,
  sourceLanguage: SourceLanguageChoiceType,
  targetLanguage: TargetLanguageType,
  config: LocalAiConfig,
  options?: LocalLlmTranslateOptions
): Promise<ModelTranslationOutput> {
  const trimmedText = typeof text === "string" ? text.trim() : "";
  if (!trimmedText) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
  }

  const prompt = buildTranslationPromptMessages(
    trimmedText,
    sourceLanguage,
    targetLanguage,
    options?.context
  );

  const rawAssistantText = await requestLocalChatCompletion(
    config,
    [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    options
  );

  const rawJson = extractJsonPayload(rawAssistantText);
  const parsed = parseTranslationModelJson(rawJson, sourceLanguage, trimmedText);
  if (!parsed.ok) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON", parsed.error);
  }

  return parsed.data;
}

/**
 * Generates a structured Thai vocabulary & grammar explanation using a loopback
 * OpenAI-compatible Local AI endpoint and validates strictly against `VocabularyResultSchema`.
 */
export async function translateVocabularyLocal(
  text: string,
  sourceLanguage: SourceLanguageChoiceType,
  config: LocalAiConfig,
  options?: LocalLlmRequestOptions
): Promise<VocabularyResultType> {
  const trimmedText = typeof text === "string" ? text.trim() : "";
  if (!trimmedText) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
  }

  const prompt = buildVocabularyPromptMessages(trimmedText, sourceLanguage);

  const rawAssistantText = await requestLocalChatCompletion(
    config,
    [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    options
  );

  const rawJson = extractJsonPayload(rawAssistantText);
  const parsed = parseVocabularyModelJson(rawJson, sourceLanguage, trimmedText);
  if (!parsed.ok) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON", parsed.error);
  }

  return parsed.data;
}

/**
 * Proofreads OCR text (fixing misreads and stripping unrelated stray artifacts without translating)
 * using a loopback OpenAI-compatible Local AI endpoint (0 Token).
 */
export async function proofreadOcrTextLocal(
  text: string,
  config: LocalAiConfig,
  options?: LocalLlmRequestOptions
): Promise<OcrProofreadOutput> {
  const trimmedText = typeof text === "string" ? text.trim() : "";
  if (!trimmedText) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
  }

  const prompt = buildOcrProofreadPromptMessages(trimmedText);
  const rawAssistantText = await requestLocalChatCompletion(
    config,
    [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    options
  );

  const rawJson = extractJsonPayload(rawAssistantText);
  const parsed = parseOcrProofreadModelJson(rawJson, trimmedText);
  if (!parsed.ok) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON", parsed.error);
  }
  return parsed.data;
}
