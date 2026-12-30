import {
  CLOUD_PROVIDER_PRESETS,
  isNonGeminiCloudProviderId,
  type NonGeminiCloudProviderId,
} from "./cloud-ai-settings";
import {
  buildOcrProofreadPromptMessages,
  buildTranslationPromptMessages,
  buildVocabularyPromptMessages,
  isPlainObject,
  parseOcrProofreadModelJson,
  parseTranslationModelJson,
  parseVocabularyModelJson,
  tryExtractJsonObject,
  type LlmChatMessage,
} from "./llm-response-parser";
import type {
  ModelTranslationOutput,
  OcrProofreadOutput,
  SourceLanguageChoiceType,
  TargetLanguageType,
  VocabularyResultType,
} from "./schemas";

// Server-side Multi-Provider Cloud AI client supporting:
//  - OpenAI-compatible HTTPS APIs (OpenAI, OpenRouter, Groq, DeepSeek, Custom)
//  - Anthropic Messages API (Claude)
// Zero external dependencies; enforces strict HTTPS-only SSRF validation and never leaks API keys.

export const DEFAULT_CLOUD_MODELS_TIMEOUT_MS = 10_000;
export const DEFAULT_CLOUD_CHAT_TIMEOUT_MS = 60_000;
export const ANTHROPIC_API_VERSION = "2023-06-01";
const MAX_ERROR_BODY_SNIPPET_CHARS = 512;

export type CloudLlmErrorCode =
  | "CLOUD_AI_INVALID_URL"
  | "CLOUD_AI_MISSING_KEY"
  | "CLOUD_AI_INVALID_KEY"
  | "CLOUD_AI_QUOTA_EXCEEDED"
  | "CLOUD_AI_MODEL_NOT_FOUND"
  | "CLOUD_AI_TIMEOUT"
  | "CLOUD_AI_UPSTREAM_ERROR"
  | "CLOUD_AI_INVALID_JSON"
  | "CLOUD_AI_ABORTED";

export interface CloudLlmErrorClassification {
  code: CloudLlmErrorCode;
  httpStatus: number;
  userMessage: string;
}

const CLOUD_LLM_ERROR_TABLE: Record<CloudLlmErrorCode, CloudLlmErrorClassification> = {
  CLOUD_AI_INVALID_URL: {
    code: "CLOUD_AI_INVALID_URL",
    httpStatus: 400,
    userMessage:
      "Base URL ของผู้ให้บริการ AI ไม่ถูกต้อง (รองรับเฉพาะ https:// สาธารณะ ไม่อนุญาต HTTP หรือ IP ภายในเครื่อง)",
  },
  CLOUD_AI_MISSING_KEY: {
    code: "CLOUD_AI_MISSING_KEY",
    httpStatus: 401,
    userMessage:
      "ยังไม่ได้ตั้งค่า API Key สำหรับผู้ให้บริการ AI ที่เลือก กรุณาใส่คีย์ในหน้า Settings ก่อนใช้งาน",
  },
  CLOUD_AI_INVALID_KEY: {
    code: "CLOUD_AI_INVALID_KEY",
    httpStatus: 401,
    userMessage:
      "API Key ของผู้ให้บริการ AI ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน กรุณาตรวจสอบคีย์ในหน้า Settings",
  },
  CLOUD_AI_QUOTA_EXCEEDED: {
    code: "CLOUD_AI_QUOTA_EXCEEDED",
    httpStatus: 429,
    userMessage:
      "เครดิตหรือโควตาของผู้ให้บริการ AI เต็มชั่วคราว กรุณารอสักครู่หรือสลับผู้ให้บริการ (พจนานุกรมในเครื่องยังใช้งานได้)",
  },
  CLOUD_AI_MODEL_NOT_FOUND: {
    code: "CLOUD_AI_MODEL_NOT_FOUND",
    httpStatus: 404,
    userMessage:
      "ไม่พบโมเดลที่ระบุในบัญชีผู้ให้บริการนี้ กรุณาตรวจสอบชื่อโมเดลหรือกดโหลดรายชื่อโมเดลในหน้า Settings",
  },
  CLOUD_AI_TIMEOUT: {
    code: "CLOUD_AI_TIMEOUT",
    httpStatus: 504,
    userMessage: "ผู้ให้บริการ AI ตอบสนองช้าเกินกำหนด กรุณาลองใหม่อีกครั้ง",
  },
  CLOUD_AI_UPSTREAM_ERROR: {
    code: "CLOUD_AI_UPSTREAM_ERROR",
    httpStatus: 502,
    userMessage:
      "ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ผู้ให้บริการ AI ได้ชั่วคราว กรุณาตรวจสอบอินเทอร์เน็ตหรือ Base URL",
  },
  CLOUD_AI_INVALID_JSON: {
    code: "CLOUD_AI_INVALID_JSON",
    httpStatus: 502,
    userMessage:
      "โมเดลตอบกลับไม่ตรงรูปแบบ JSON ที่รองรับ แนะนำให้ลองเปลี่ยนโมเดลหรือใช้ Gemini AI",
  },
  CLOUD_AI_ABORTED: {
    code: "CLOUD_AI_ABORTED",
    httpStatus: 499,
    userMessage: "คำขอถูกยกเลิกแล้ว",
  },
};

export class CloudLlmError extends Error {
  readonly code: CloudLlmErrorCode;
  readonly httpStatus: number;
  readonly userMessage: string;

  constructor(code: CloudLlmErrorCode, cause?: unknown) {
    const info = CLOUD_LLM_ERROR_TABLE[code];
    super(info.userMessage);
    this.name = "CloudLlmError";
    this.code = info.code;
    this.httpStatus = info.httpStatus;
    this.userMessage = info.userMessage;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

export interface CloudAiRequestConfig {
  preset: NonGeminiCloudProviderId;
  model: string;
  baseUrl?: string;
}

export interface CloudLlmRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  apiKey?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface CloudLlmTranslateOptions extends CloudLlmRequestOptions {
  context?: readonly string[];
}

export interface CloudConnectionTestResult {
  connected: boolean;
  provider: NonGeminiCloudProviderId;
  model: string;
  availableModels?: string[];
  message: string;
}

const CONTROL_OR_WHITESPACE_RE = /[\u0000-\u0020\u007F\\]/;
const IPV4_LITERAL_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const NUMERIC_HOST_RE = /^(?:0x[0-9a-f]+|\d+)$/i;

function isCloudLlmErrorCode(value: unknown): value is CloudLlmErrorCode {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(CLOUD_LLM_ERROR_TABLE, value)
  );
}

/**
 * Classifies any thrown error from Cloud AI requests into a deterministic
 * status code and Thai user-facing message without leaking secrets or raw bodies.
 */
export function classifyCloudLlmError(err: unknown): CloudLlmErrorClassification {
  if (err instanceof CloudLlmError) {
    return { ...CLOUD_LLM_ERROR_TABLE[err.code] };
  }
  if (typeof err === "object" && err !== null) {
    const record = err as { name?: unknown; code?: unknown };
    if (record.name === "CloudLlmError" && isCloudLlmErrorCode(record.code)) {
      return { ...CLOUD_LLM_ERROR_TABLE[record.code] };
    }
    if (record.name === "AbortError") {
      return { ...CLOUD_LLM_ERROR_TABLE.CLOUD_AI_ABORTED };
    }
    if (record.name === "TimeoutError") {
      return { ...CLOUD_LLM_ERROR_TABLE.CLOUD_AI_TIMEOUT };
    }
  }
  return { ...CLOUD_LLM_ERROR_TABLE.CLOUD_AI_UPSTREAM_ERROR };
}

function isBlockedIpv4(host: string): boolean {
  const match = IPV4_LITERAL_RE.exec(host);
  if (!match) return false;
  const octets = match.slice(1).map((n) => Number(n));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 192 && b === 0 && octets[2] === 0) return true; // 192.0.0.0/24
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function isBlockedHostname(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.$/, "");
  if (!host) return true;

  // Reject IPv6 literals entirely (loopback ::1, ULA fc00::/7, link-local fe80::/10, v4-mapped)
  if (host.startsWith("[") || host.includes(":")) return true;

  // Reject localhost and internal DNS suffixes
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }

  // Reject single-label hostnames and integer/hex IP encodings (e.g. http://2130706433)
  if (!host.includes(".") || NUMERIC_HOST_RE.test(host)) {
    return true;
  }

  if (IPV4_LITERAL_RE.test(host)) {
    return isBlockedIpv4(host);
  }

  // Reject dotted octal/hex IP tricks where every label is numeric/hex
  const labels = host.split(".");
  if (labels.every((lbl) => /^(?:0x[0-9a-f]+|\d+)$/i.test(lbl))) {
    return true;
  }

  return false;
}

/**
 * Strictly validates and canonicalizes an external Cloud AI Base URL.
 * - Requires `https:` scheme only
 * - Rejects credentials, query strings, fragments, and control/whitespace chars
 * - Blocks loopback, private RFC1918, link-local/metadata, IPv6, and non-FQDN hosts
 * - Strips trailing slashes cleanly
 */
export function validateCloudEndpointUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    throw new CloudLlmError("CLOUD_AI_INVALID_URL");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_OR_WHITESPACE_RE.test(trimmed)) {
    throw new CloudLlmError("CLOUD_AI_INVALID_URL");
  }
  if (trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("@")) {
    throw new CloudLlmError("CLOUD_AI_INVALID_URL");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CloudLlmError("CLOUD_AI_INVALID_URL");
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new CloudLlmError("CLOUD_AI_INVALID_URL");
  }

  if (isBlockedHostname(parsed.hostname)) {
    throw new CloudLlmError("CLOUD_AI_INVALID_URL");
  }

  if (parsed.port) {
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new CloudLlmError("CLOUD_AI_INVALID_URL");
    }
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${normalizedPath}`;
}

/**
 * Resolves the authoritative HTTPS Base URL for a given cloud provider preset.
 * Built-in presets ALWAYS use their pinned official HTTPS URL (ignoring untrusted overrides).
 */
export function resolveCloudBaseUrl(
  preset: NonGeminiCloudProviderId,
  customBaseUrl?: string
): string {
  if (!isNonGeminiCloudProviderId(preset)) {
    throw new CloudLlmError("CLOUD_AI_INVALID_URL");
  }
  if (preset !== "custom") {
    return validateCloudEndpointUrl(CLOUD_PROVIDER_PRESETS[preset].defaultBaseUrl);
  }
  return validateCloudEndpointUrl(customBaseUrl ?? "");
}

/**
 * Resolves a provider's API key from server-side environment variables only.
 * Priority: Electron-injected `KOTOBA_CLOUD_KEY_<PROVIDER>` -> standard env var (`OPENAI_API_KEY`, etc.).
 */
export function resolveCloudApiKeyFromEnv(
  preset: NonGeminiCloudProviderId,
  env: Record<string, string | undefined> = process.env
): { key: string | null; source: "saved" | "environment" | "none" } {
  if (!isNonGeminiCloudProviderId(preset)) {
    return { key: null, source: "none" };
  }
  const meta = CLOUD_PROVIDER_PRESETS[preset];
  const kotobaVal = typeof env[meta.kotobaEnvVar] === "string" ? env[meta.kotobaEnvVar]!.trim() : "";
  if (kotobaVal) {
    return { key: kotobaVal, source: "saved" };
  }
  const stdVal =
    typeof env[meta.standardEnvVar] === "string" ? env[meta.standardEnvVar]!.trim() : "";
  if (stdVal) {
    return { key: stdVal, source: "environment" };
  }
  return { key: null, source: "none" };
}

function resolveRequiredApiKey(
  preset: NonGeminiCloudProviderId,
  options?: CloudLlmRequestOptions
): string {
  if (typeof options?.apiKey === "string" && options.apiKey.trim()) {
    return options.apiKey.trim();
  }
  const resolved = resolveCloudApiKeyFromEnv(preset, options?.env);
  if (!resolved.key) {
    throw new CloudLlmError("CLOUD_AI_MISSING_KEY");
  }
  return resolved.key;
}

function normalizeTimeoutMs(raw: number | undefined, fallback: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return fallback;
}

async function fetchCloudJson(
  url: string,
  init: Omit<RequestInit, "redirect" | "signal">,
  options: {
    signal?: AbortSignal;
    timeoutMs: number;
    fetchImpl?: typeof fetch;
    treatNotFoundAsMissingModel: boolean;
  }
): Promise<unknown> {
  if (options.signal?.aborted) {
    throw new CloudLlmError("CLOUD_AI_ABORTED");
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

  const doFetch = options.fetchImpl ?? globalThis.fetch;

  try {
    let response: Response;
    try {
      response = await doFetch(url, {
        ...init,
        redirect: "error",
        signal: controller.signal,
      });
    } catch (err) {
      if (abortReason === "user" || options.signal?.aborted) {
        throw new CloudLlmError("CLOUD_AI_ABORTED");
      }
      if (abortReason === "timeout") {
        throw new CloudLlmError("CLOUD_AI_TIMEOUT");
      }
      throw new CloudLlmError("CLOUD_AI_UPSTREAM_ERROR");
    }

    if (!response.ok) {
      let bodySnippet = "";
      try {
        bodySnippet = (await response.text())
          .slice(0, MAX_ERROR_BODY_SNIPPET_CHARS)
          .toLowerCase();
      } catch {
        if (abortReason === "user" || options.signal?.aborted) {
          throw new CloudLlmError("CLOUD_AI_ABORTED");
        }
        if (abortReason === "timeout") {
          throw new CloudLlmError("CLOUD_AI_TIMEOUT");
        }
      }

      if (response.status === 401 || response.status === 403) {
        throw new CloudLlmError("CLOUD_AI_INVALID_KEY");
      }
      if (response.status === 402 || response.status === 429) {
        throw new CloudLlmError("CLOUD_AI_QUOTA_EXCEEDED");
      }
      if (response.status === 408 || response.status === 504) {
        throw new CloudLlmError("CLOUD_AI_TIMEOUT");
      }
      if (
        bodySnippet.includes("insufficient_quota") ||
        bodySnippet.includes("rate_limit") ||
        bodySnippet.includes("credit balance") ||
        bodySnippet.includes("quota exceeded")
      ) {
        throw new CloudLlmError("CLOUD_AI_QUOTA_EXCEEDED");
      }
      if (
        options.treatNotFoundAsMissingModel &&
        (response.status === 404 ||
          (response.status === 400 &&
            bodySnippet.includes("model") &&
            (bodySnippet.includes("not found") ||
              bodySnippet.includes("does not exist") ||
              bodySnippet.includes("invalid") ||
              bodySnippet.includes("unknown"))))
      ) {
        throw new CloudLlmError("CLOUD_AI_MODEL_NOT_FOUND");
      }
      if (
        bodySnippet.includes("invalid_api_key") ||
        bodySnippet.includes("authentication_error") ||
        bodySnippet.includes("incorrect api key")
      ) {
        throw new CloudLlmError("CLOUD_AI_INVALID_KEY");
      }

      throw new CloudLlmError("CLOUD_AI_UPSTREAM_ERROR");
    }

    let rawBody: string;
    try {
      rawBody = await response.text();
    } catch {
      if (abortReason === "user" || options.signal?.aborted) {
        throw new CloudLlmError("CLOUD_AI_ABORTED");
      }
      if (abortReason === "timeout") {
        throw new CloudLlmError("CLOUD_AI_TIMEOUT");
      }
      throw new CloudLlmError("CLOUD_AI_UPSTREAM_ERROR");
    }

    try {
      return JSON.parse(rawBody);
    } catch {
      throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
    }
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

function buildOpenAiHeaders(preset: NonGeminiCloudProviderId, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    Authorization: `Bearer ${apiKey}`,
  };
  if (preset === "openrouter") {
    headers["HTTP-Referer"] = "https://kotoba.local";
    headers["X-Title"] = "Kotoba Translator";
  }
  return headers;
}

function extractOpenAiCompletionText(payload: unknown): string {
  if (!isPlainObject(payload) || !Array.isArray(payload.choices) || payload.choices.length === 0) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  }
  const firstChoice = payload.choices[0];
  if (!isPlainObject(firstChoice) || !isPlainObject(firstChoice.message)) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  }
  const content = firstChoice.message.content;
  if (typeof content === "string") {
    if (!content.trim()) throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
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
    if (!joined) throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
    return joined;
  }
  throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
}

function extractAnthropicMessageText(payload: unknown): string {
  if (!isPlainObject(payload) || !Array.isArray(payload.content) || payload.content.length === 0) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  }
  const joined = payload.content
    .map((block) => {
      if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") {
        return block.text;
      }
      return "";
    })
    .join("")
    .trim();
  if (!joined) throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  return joined;
}

async function requestCloudCompletion(
  config: CloudAiRequestConfig,
  messages: LlmChatMessage[],
  options?: CloudLlmRequestOptions & { maxTokens?: number }
): Promise<string> {
  const baseUrl = resolveCloudBaseUrl(config.preset, config.baseUrl);
  const model = typeof config.model === "string" ? config.model.trim() : "";
  if (!model) {
    throw new CloudLlmError("CLOUD_AI_MODEL_NOT_FOUND");
  }
  const apiKey = resolveRequiredApiKey(config.preset, options);
  const timeoutMs = normalizeTimeoutMs(options?.timeoutMs, DEFAULT_CLOUD_CHAT_TIMEOUT_MS);
  const protocol = CLOUD_PROVIDER_PRESETS[config.preset].protocol;

  if (protocol === "anthropic") {
    const systemMsg = messages.find((m) => m.role === "system")?.content ?? "";
    const userMessages = messages
      .filter((m) => m.role === "user")
      .map((m) => ({ role: "user" as const, content: m.content }));

    const payload = await fetchCloudJson(
      `${baseUrl}/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "x-api-key": apiKey,
          "anthropic-version": ANTHROPIC_API_VERSION,
        },
        body: JSON.stringify({
          model,
          max_tokens: options?.maxTokens ?? 2048,
          temperature: 0.2,
          ...(systemMsg ? { system: systemMsg } : {}),
          messages: userMessages,
        }),
      },
      {
        signal: options?.signal,
        timeoutMs,
        fetchImpl: options?.fetchImpl,
        treatNotFoundAsMissingModel: true,
      }
    );
    return extractAnthropicMessageText(payload);
  }

  // OpenAI-compatible protocol (OpenAI, OpenRouter, Groq, DeepSeek, Custom)
  const payload = await fetchCloudJson(
    `${baseUrl}/chat/completions`,
    {
      method: "POST",
      headers: buildOpenAiHeaders(config.preset, apiKey),
      body: JSON.stringify({
        model,
        temperature: 0.2,
        stream: false,
        ...(options?.maxTokens ? { max_tokens: options.maxTokens } : {}),
        messages,
      }),
    },
    {
      signal: options?.signal,
      timeoutMs,
      fetchImpl: options?.fetchImpl,
      treatNotFoundAsMissingModel: true,
    }
  );
  return extractOpenAiCompletionText(payload);
}

/**
 * Queries `GET <baseUrl>/models` on an OpenAI-compatible Cloud endpoint and returns
 * deduplicated, sorted model IDs. For Anthropic, returns curated suggested models.
 */
export async function listCloudModels(
  config: Pick<CloudAiRequestConfig, "preset" | "baseUrl">,
  options?: CloudLlmRequestOptions
): Promise<string[]> {
  const meta = CLOUD_PROVIDER_PRESETS[config.preset];
  if (!meta) {
    throw new CloudLlmError("CLOUD_AI_INVALID_URL");
  }
  if (!meta.supportsModelList) {
    return [...meta.suggestedModels];
  }

  const baseUrl = resolveCloudBaseUrl(config.preset, config.baseUrl);
  const apiKey = resolveRequiredApiKey(config.preset, options);
  const timeoutMs = normalizeTimeoutMs(options?.timeoutMs, DEFAULT_CLOUD_MODELS_TIMEOUT_MS);

  const headers = buildOpenAiHeaders(config.preset, apiKey);
  delete headers["Content-Type"];

  const payload = await fetchCloudJson(
    `${baseUrl}/models`,
    {
      method: "GET",
      headers,
    },
    {
      signal: options?.signal,
      timeoutMs,
      fetchImpl: options?.fetchImpl,
      treatNotFoundAsMissingModel: false,
    }
  );

  if (!isPlainObject(payload)) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  }

  const rawList = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.models)
      ? payload.models
      : null;

  if (!rawList) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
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
    if (candidate) uniqueIds.add(candidate);
  }

  return Array.from(uniqueIds).sort((a, b) => a.localeCompare(b));
}

/**
 * Verifies API key and endpoint connectivity for a non-Gemini Cloud provider.
 * Uses zero-token `GET /models` when supported, falling back to a minimal ping if needed.
 */
export async function testCloudConnection(
  config: CloudAiRequestConfig,
  options?: CloudLlmRequestOptions
): Promise<CloudConnectionTestResult> {
  const meta = CLOUD_PROVIDER_PRESETS[config.preset];
  if (!meta) {
    throw new CloudLlmError("CLOUD_AI_INVALID_URL");
  }

  const model = (config.model || meta.defaultModel).trim();
  resolveCloudBaseUrl(config.preset, config.baseUrl);
  resolveRequiredApiKey(config.preset, options);

  if (meta.supportsModelList) {
    try {
      const models = await listCloudModels(config, options);
      const hasRequestedModel = !model || models.length === 0 || models.includes(model);
      return {
        connected: true,
        provider: config.preset,
        model,
        availableModels: models,
        message: hasRequestedModel
          ? `เชื่อมต่อ ${meta.badgeLabel} สำเร็จ (พบ ${models.length} โมเดล)`
          : `เชื่อมต่อ ${meta.badgeLabel} สำเร็จ (พบ ${models.length} โมเดล — กรุณาตรวจชื่อโมเดล "${model}")`,
      };
    } catch (err) {
      // Some custom OpenAI-compatible gateways disable GET /models while supporting /chat/completions
      if (
        err instanceof CloudLlmError &&
        (err.code === "CLOUD_AI_INVALID_KEY" ||
          err.code === "CLOUD_AI_MISSING_KEY" ||
          err.code === "CLOUD_AI_INVALID_URL" ||
          err.code === "CLOUD_AI_QUOTA_EXCEEDED" ||
          err.code === "CLOUD_AI_TIMEOUT" ||
          err.code === "CLOUD_AI_ABORTED")
      ) {
        throw err;
      }
      if (!model) throw err;
    }
  }

  // Minimal completion ping for Anthropic or custom gateways without GET /models
  if (!model) {
    throw new CloudLlmError("CLOUD_AI_MODEL_NOT_FOUND");
  }
  await requestCloudCompletion(
    { ...config, model },
    [{ role: "user", content: "Reply with OK" }],
    {
      ...options,
      timeoutMs: normalizeTimeoutMs(options?.timeoutMs, 15_000),
      maxTokens: 8,
    }
  );

  return {
    connected: true,
    provider: config.preset,
    model,
    message: `เชื่อมต่อ ${meta.badgeLabel} (${model}) สำเร็จ`,
  };
}

/**
 * Translates text into natural Thai using a configured Cloud AI provider and validates
 * strictly against `ModelTranslationOutputSchema`.
 */
export async function translateCoreCloud(
  text: string,
  sourceLanguage: SourceLanguageChoiceType,
  targetLanguage: TargetLanguageType,
  config: CloudAiRequestConfig,
  options?: CloudLlmTranslateOptions
): Promise<ModelTranslationOutput> {
  const trimmedText = typeof text === "string" ? text.trim() : "";
  if (!trimmedText) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  }

  const prompt = buildTranslationPromptMessages(
    trimmedText,
    sourceLanguage,
    targetLanguage,
    options?.context
  );

  const rawAssistantText = await requestCloudCompletion(
    config,
    [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    options
  );

  const rawJson = tryExtractJsonObject(rawAssistantText);
  if (!rawJson) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  }

  const parsed = parseTranslationModelJson(rawJson, sourceLanguage, trimmedText);
  if (!parsed.ok) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON", parsed.error);
  }
  return parsed.data;
}

/**
 * Generates structured Thai vocabulary & grammar analysis using a Cloud AI provider
 * and validates strictly against `VocabularyResultSchema`.
 */
export async function translateVocabularyCloud(
  text: string,
  sourceLanguage: SourceLanguageChoiceType,
  config: CloudAiRequestConfig,
  options?: CloudLlmRequestOptions
): Promise<VocabularyResultType> {
  const trimmedText = typeof text === "string" ? text.trim() : "";
  if (!trimmedText) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  }

  const prompt = buildVocabularyPromptMessages(trimmedText, sourceLanguage);

  const rawAssistantText = await requestCloudCompletion(
    config,
    [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    options
  );

  const rawJson = tryExtractJsonObject(rawAssistantText);
  if (!rawJson) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  }

  const parsed = parseVocabularyModelJson(rawJson, sourceLanguage, trimmedText);
  if (!parsed.ok) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON", parsed.error);
  }
  return parsed.data;
}

/**
 * Proofreads OCR text (fixing misreads and stripping unrelated stray artifacts without translating)
 * using the configured Cloud AI provider.
 */
export async function proofreadOcrTextCloud(
  text: string,
  config: CloudAiRequestConfig,
  options?: CloudLlmRequestOptions
): Promise<OcrProofreadOutput> {
  const trimmedText = typeof text === "string" ? text.trim() : "";
  if (!trimmedText) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  }

  const prompt = buildOcrProofreadPromptMessages(trimmedText);
  const rawAssistantText = await requestCloudCompletion(
    config,
    [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    {
      ...options,
      maxTokens: 1024,
    }
  );

  const rawJson = tryExtractJsonObject(rawAssistantText);
  if (!rawJson) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
  }

  const parsed = parseOcrProofreadModelJson(rawJson, trimmedText);
  if (!parsed.ok) {
    throw new CloudLlmError("CLOUD_AI_INVALID_JSON", parsed.error);
  }
  return parsed.data;
}
