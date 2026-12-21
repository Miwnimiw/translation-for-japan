import {
  ModelTranslationOutputSchema,
  VocabularyResultSchema,
  type ModelTranslationOutput,
  type SourceLanguageChoiceType,
  type SourceLanguageType,
  type TargetLanguageType,
  type VocabularyResultType,
} from "./schemas";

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
const JAPANESE_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/;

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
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
      // Unclosed brace from openPos onward; no balanced object can exist starting here
      return null;
    }

    const slice = text.slice(openPos, closePos + 1);
    const parsed = tryParseJsonObject(slice);
    if (parsed !== null) {
      return parsed;
    }

    // Stray `{...}` prose prefix — continue scanning after this opening brace
    startIndex = openPos + 1;
  }

  return null;
}

/**
 * Strips `<think>...</think>` blocks and Markdown code fences, then extracts
 * and parses the outermost balanced JSON object. Throws `LOCAL_AI_INVALID_JSON`
 * if no valid JSON object can be recovered.
 */
export function extractJsonPayload(rawText: string): Record<string, unknown> {
  if (typeof rawText !== "string") {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
  }

  let cleaned = rawText.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "").trim();
  const orphanCloseThink = cleaned.toLowerCase().lastIndexOf("</think>");
  if (orphanCloseThink !== -1) {
    cleaned = cleaned.slice(orphanCloseThink + "</think>".length).trim();
  }
  if (!cleaned) {
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
  }

  // Prefer fenced Markdown JSON/code blocks when present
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

  // Try direct parse on cleaned text (with stray fence markers stripped)
  const unfenced = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  const direct = tryParseJsonObject(unfenced);
  if (direct !== null) {
    return direct;
  }

  const balanced = scanBalancedJsonObject(unfenced);
  if (balanced !== null) {
    return balanced;
  }

  throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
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

function normalizeSourceLanguage(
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

  const contextLines = (options?.context ?? [])
    .map((line) => (typeof line === "string" ? line.trim() : ""))
    .filter((line) => line.length > 0);

  const systemPrompt = [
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

  const rawAssistantText = await requestLocalChatCompletion(
    config,
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: userLines.join("\n") },
    ],
    options
  );

  const rawJson = extractJsonPayload(rawAssistantText);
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
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON", validated.error);
  }

  return validated.data;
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

  const systemPrompt = [
    "You are Kotoba, a Japanese and English teacher explaining vocabulary and grammar in natural Thai.",
    "Return ONLY a single valid JSON object with NO markdown fences and NO extra commentary.",
    'Required JSON keys: {"sourceLanguage": "Japanese" | "English", "word": string, "reading": string | null, "partOfSpeech": string | null, "meaning": string[], "explanation": string, "usageNote": string | null, "kanjiBreakdown": [{"kanji": string, "reading": string, "meaning": string}] | null, "relatedWords": [{"word": string, "reading": string | null, "meaning": string}], "examples": [{"original": string, "reading": string, "translation": string}], "grammarPoints": [{"structure": string, "meaning": string, "conditions": string | null, "examples": [], "comparison": string | null}] | null, "uncertain": boolean | null}.',
    'All meanings, explanations, and translations must be written in clear Thai. "meaning" must contain at least 1 Thai meaning.',
  ].join("\n");

  const userPrompt = [
    `Source language hint: ${sourceLanguage}`,
    "Analyze and explain the following text in Thai JSON:",
    trimmedText,
  ].join("\n");

  const rawAssistantText = await requestLocalChatCompletion(
    config,
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    options
  );

  const rawJson = extractJsonPayload(rawAssistantText);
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
    throw new LocalLlmError("LOCAL_AI_INVALID_JSON", validated.error);
  }

  return validated.data;
}
