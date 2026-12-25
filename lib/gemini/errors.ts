// Server-only. Never import this file from a "use client" component.
import {
  InvalidQuotaConfigError,
  type LocalRateLimitReason,
} from "../gemini-rate-limiter";

export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
export const GEMINI_API_VERSION = process.env.GEMINI_API_VERSION?.trim() || "v1beta";
export const DEFAULT_TIMEOUT_MS = 25000; // 25 seconds timeout
export const DEFAULT_STATUS_TIMEOUT_MS = 10000; // 10 seconds timeout for connectivity probe
export const MAX_QUEUE_WAIT_MS = 15000; // 15 seconds max queue wait
export const STATUS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes status cache TTL
export const GEMINI_RUNTIME_STATE_VERSION = "qrl3-v1";
export const GEMINI_TELEMETRY_SCHEMA_VERSION = "qrl4-v1";
export const DIAGNOSTIC_EVENT_BUFFER_CAPACITY = 200;
const RETRY_BASE_DELAY_MS = 1000;
const RETRY_JITTER_MS = 400;
export const MAX_BACKOFF_MS = 10000; // 10 seconds hard ceiling for any single retry wait
const MAX_PROVIDER_RETRY_DELAY_MS = 24 * 60 * 60 * 1000; // 24h sanity cap for parsed RetryInfo

export type GeminiErrorCategory =
  | "RATE_LIMIT_TRANSIENT"
  | "QUOTA_EXHAUSTED_DAILY"
  | "QUOTA_LIMIT_ZERO"
  | "SERVICE_UNAVAILABLE"
  | "AUTH_ERROR"
  | "MODEL_NOT_FOUND"
  | "INVALID_REQUEST"
  | "CONTENT_BLOCKED"
  | "QUEUE_OVERLOADED"
  | "QUEUE_TIMEOUT"
  | "REQUEST_TIMEOUT"
  | "ABORTED"
  | "UNKNOWN_ERROR";

export type GeminiQuotaType =
  | "RPM"
  | "TPM"
  | "BURST"
  | "RPD"
  | "LIMIT_ZERO"
  | "BILLING"
  | "UNKNOWN";

export interface GeminiQuotaViolationSummary {
  quotaId?: string;
  quotaMetric?: string;
  quotaValue?: string;
  quotaDimensions?: Record<string, string>;
  subject?: string;
  description?: string;
}

export interface GeminiQuotaFailureInfo {
  quotaType: GeminiQuotaType;
  retryable: boolean;
  violations: GeminiQuotaViolationSummary[];
  errorInfoReason?: string;
  errorInfoDomain?: string;
}

export interface GeminiErrorClassification {
  category: GeminiErrorCategory;
  retryable: boolean;
  httpStatus: number;
  code: string;
  userMessage: string;
  retryAfterMs?: number;
  retryAfterSeconds?: number;
  upstreamStatus?: number;
  quotaFailure?: GeminiQuotaFailureInfo;
}

export class GeminiConfigError extends Error {}
export class GeminiTimeoutError extends Error {}
export class GeminiTranslationError extends Error {}
export class GeminiRateLimitError extends Error {
  readonly classification?: GeminiErrorClassification;
  readonly retryAfterMs?: number;
  readonly retryAfterSeconds?: number;

  constructor(
    message = "โควตาการเรียกใช้ Gemini API เต็มชั่วคราว (Rate Limit) กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
    classification?: GeminiErrorClassification
  ) {
    super(message);
    this.name = "GeminiRateLimitError";
    if (classification) {
      this.classification = classification;
      this.retryAfterMs = classification.retryAfterMs;
      this.retryAfterSeconds = classification.retryAfterSeconds;
    }
  }
}
export class GeminiProviderError extends Error {
  readonly classification: GeminiErrorClassification;
  readonly retryAfterMs?: number;
  readonly retryAfterSeconds?: number;

  constructor(classification: GeminiErrorClassification) {
    super(classification.userMessage);
    this.name = "GeminiProviderError";
    this.classification = classification;
    this.retryAfterMs = classification.retryAfterMs;
    this.retryAfterSeconds = classification.retryAfterSeconds;
  }
}
export class GeminiQueueTimeoutError extends GeminiTimeoutError {
  constructor(
    message = "รอคิวประมวลผล Gemini นานเกินกำหนด กรุณาลองใหม่อีกครั้ง"
  ) {
    super(message);
    this.name = "GeminiQueueTimeoutError";
  }
}
export class GeminiQueueOverflowError extends GeminiRateLimitError {
  constructor(
    message = "มีคำขอรอคิวประมวลผลจำนวนมาก กรุณารอสักครู่แล้วลองใหม่อีกครั้ง"
  ) {
    super(message);
    this.name = "GeminiQueueOverflowError";
  }
}
export class GeminiLocalRateLimitError extends GeminiRateLimitError {
  readonly localReason: LocalRateLimitReason;
  readonly isLocalLimit = true;

  constructor(
    localReason: LocalRateLimitReason,
    message: string,
    classification: GeminiErrorClassification
  ) {
    super(message, classification);
    this.name = "GeminiLocalRateLimitError";
    this.localReason = localReason;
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
  queueWaitMs?: number;
  maxRateWaitMs?: number;
  modelName?: string;
  signal?: AbortSignal;
  imageBuffer?: Buffer;
  context?: string[];
}

export interface CheckGeminiStatusOptions {
  forceRefresh?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  queueWaitMs?: number;
  maxRateWaitMs?: number;
  modelName?: string;
}

export type GeminiStatusFailureReason =
  | "missing_key"
  | "invalid_key"
  | "config_error"
  | "model_not_found"
  | "rate_limited"
  | "queue_overloaded"
  | "timeout"
  | "aborted"
  | "unreachable";


export function isGeminiQueueTimeoutError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof GeminiQueueTimeoutError) return true;
  return err instanceof Error && err.name === "GeminiQueueTimeoutError";
}

export function isGeminiQueueOverflowError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof GeminiQueueOverflowError) return true;
  return err instanceof Error && err.name === "GeminiQueueOverflowError";
}

export function isGeminiLocalRateLimitError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof GeminiLocalRateLimitError) return true;
  return err instanceof Error && err.name === "GeminiLocalRateLimitError";
}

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

// -------------------------------------------------------------
// Structured Provider Error Classification, RetryInfo & QuotaFailure
// -------------------------------------------------------------

interface GoogleRpcErrorInfo {
  reason?: string;
  domain?: string;
  metadata?: Record<string, string>;
}

export function tryParseApiErrorJson(err: unknown): Record<string, unknown> | null {
  if (!(err instanceof Error) || typeof err.message !== "string") return null;
  const msg = err.message.trim();
  const startIdx = msg.indexOf("{");
  const endIdx = msg.lastIndexOf("}");
  if (startIdx < 0 || endIdx <= startIdx) return null;
  try {
    const parsed = JSON.parse(msg.slice(startIdx, endIdx + 1)) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function getErrorDetailsArray(err: unknown): Record<string, unknown>[] {
  if (typeof err !== "object" || err === null) return [];
  const rec = err as Record<string, unknown>;

  // 1) Legacy @google/generative-ai shape (`err.errorDetails`) or direct `err.details`
  const direct = Array.isArray(rec.errorDetails)
    ? rec.errorDetails
    : Array.isArray(rec.details)
      ? rec.details
      : null;
  if (direct) {
    return direct.filter(
      (item): item is Record<string, unknown> => typeof item === "object" && item !== null
    );
  }

  // 2) @google/genai ApiError shape: JSON payload embedded in `err.message`
  const parsed = tryParseApiErrorJson(err);
  if (parsed) {
    const innerError =
      typeof parsed.error === "object" && parsed.error !== null
        ? (parsed.error as Record<string, unknown>)
        : parsed;
    if (Array.isArray(innerError.details)) {
      return innerError.details.filter(
        (item): item is Record<string, unknown> => typeof item === "object" && item !== null
      );
    }
  }

  return [];
}

function getRpcDetailType(detail: Record<string, unknown>): string {
  const rawType = detail["@type"];
  return typeof rawType === "string" ? rawType : "";
}

function isRpcDetailType(detail: Record<string, unknown>, suffix: string): boolean {
  const type = getRpcDetailType(detail);
  return type === suffix || type.endsWith(`/${suffix}`);
}

function parseProtobufDurationToMs(value: unknown): number | null {
  if (typeof value === "string") {
    const match = /^\s*(\d+)(?:\.(\d{1,9}))?\s*s\s*$/.exec(value);
    if (!match) return null;
    const wholeSec = Number(match[1]);
    if (!Number.isSafeInteger(wholeSec) || wholeSec < 0) return null;
    const fracStr = match[2] ?? "";
    const nanos = fracStr ? Number(fracStr.padEnd(9, "0")) : 0;
    if (!Number.isSafeInteger(nanos) || nanos < 0 || nanos >= 1_000_000_000) return null;
    const ms = wholeSec * 1000 + Math.ceil(nanos / 1_000_000);
    if (!Number.isFinite(ms) || ms < 0 || ms > MAX_PROVIDER_RETRY_DELAY_MS) return null;
    return ms;
  }

  if (typeof value === "object" && value !== null) {
    const rec = value as Record<string, unknown>;
    const rawSec = rec.seconds;
    const rawNanos = rec.nanos ?? 0;
    const sec =
      typeof rawSec === "number"
        ? rawSec
        : typeof rawSec === "string" && /^\d+$/.test(rawSec.trim())
          ? Number(rawSec.trim())
          : NaN;
    const nanos =
      typeof rawNanos === "number"
        ? rawNanos
        : typeof rawNanos === "string" && /^\d+$/.test(rawNanos.trim())
          ? Number(rawNanos.trim())
          : NaN;
    if (
      !Number.isSafeInteger(sec) ||
      sec < 0 ||
      !Number.isSafeInteger(nanos) ||
      nanos < 0 ||
      nanos >= 1_000_000_000
    ) {
      return null;
    }
    const ms = sec * 1000 + Math.ceil(nanos / 1_000_000);
    if (!Number.isFinite(ms) || ms < 0 || ms > MAX_PROVIDER_RETRY_DELAY_MS) return null;
    return ms;
  }

  return null;
}

/**
 * Extract structured retry delay in milliseconds from Google RPC RetryInfo
 * (`@google/generative-ai@0.21.0` strips HTTP Retry-After headers in handleResponseNotOk,
 *  so `errorDetails` google.rpc.RetryInfo.retryDelay is the primary verified source).
 */
export function extractGeminiRetryDelay(err: unknown): number | null {
  if (typeof err !== "object" || err === null) return null;

  const details = getErrorDetailsArray(err);
  for (const detail of details) {
    if (!isRpcDetailType(detail, "google.rpc.RetryInfo")) continue;
    const parsedMs = parseProtobufDurationToMs(detail.retryDelay);
    if (parsedMs !== null) {
      return parsedMs;
    }
  }

  return null;
}

function extractStringMap(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") {
      out[k] = v;
      count += 1;
    } else if (typeof v === "number" || typeof v === "boolean") {
      out[k] = String(v);
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function extractGeminiErrorInfo(err: unknown): GoogleRpcErrorInfo | null {
  const details = getErrorDetailsArray(err);
  for (const detail of details) {
    if (!isRpcDetailType(detail, "google.rpc.ErrorInfo")) continue;
    return {
      reason: typeof detail.reason === "string" ? detail.reason : undefined,
      domain: typeof detail.domain === "string" ? detail.domain : undefined,
      metadata: extractStringMap(detail.metadata),
    };
  }
  return null;
}

const BILLING_ERROR_REASONS = new Set([
  "BILLING_DISABLED",
  "BILLING_NOT_ACTIVE",
  "ACCOUNT_STATE_INVALID",
  "CONSUMER_SUSPENDED",
  "BILLING_ACCOUNT_NOT_FOUND",
]);

const AUTH_INVALID_KEY_REASONS = new Set([
  "API_KEY_INVALID",
  "API_KEY_EXPIRED",
  "API_KEY_NOT_FOUND",
]);

const AUTH_PERMISSION_REASONS = new Set([
  "API_KEY_SERVICE_BLOCKED",
  "API_KEY_HTTP_REFERRER_BLOCKED",
  "API_KEY_IP_ADDRESS_BLOCKED",
  "API_KEY_ANDROID_APP_BLOCKED",
  "API_KEY_IOS_APP_BLOCKED",
  "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
  "IAM_PERMISSION_DENIED",
  "PERMISSION_DENIED",
  "SERVICE_DISABLED",
]);

function classifySingleQuotaViolation(violation: GeminiQuotaViolationSummary): GeminiQuotaType {
  const idLower = (violation.quotaId ?? "").toLowerCase();
  const metricLower = (violation.quotaMetric ?? "").toLowerCase();
  const descLower = (violation.description ?? "").toLowerCase();
  const combinedIdMetric = `${idLower} ${metricLower}`;

  if (
    combinedIdMetric.includes("billing") ||
    descLower.includes("billing disabled") ||
    descLower.includes("billing not active")
  ) {
    return "BILLING";
  }

  if (
    violation.quotaValue === "0" ||
    /\blimit\s*[:=]\s*0\b/.test(descLower) ||
    /\blimit of 0\b/.test(descLower)
  ) {
    return "LIMIT_ZERO";
  }

  if (
    combinedIdMetric.includes("perday") ||
    combinedIdMetric.includes("per_day") ||
    combinedIdMetric.includes("daily") ||
    combinedIdMetric.includes("requestsperday") ||
    combinedIdMetric.includes("tokensperday")
  ) {
    return "RPD";
  }

  const isPerMinute =
    combinedIdMetric.includes("perminute") ||
    combinedIdMetric.includes("per_minute") ||
    combinedIdMetric.includes("permodelperminute");

  if (
    isPerMinute &&
    (combinedIdMetric.includes("token") || combinedIdMetric.includes("tpm"))
  ) {
    return "TPM";
  }

  if (
    isPerMinute ||
    combinedIdMetric.includes("requestsperminute") ||
    combinedIdMetric.includes("requests_per_minute")
  ) {
    return "RPM";
  }

  if (
    combinedIdMetric.includes("persecond") ||
    combinedIdMetric.includes("per_second") ||
    combinedIdMetric.includes("burst") ||
    combinedIdMetric.includes("concurrent")
  ) {
    return "BURST";
  }

  return "UNKNOWN";
}

function pickHighestPrecedenceQuotaType(types: GeminiQuotaType[]): GeminiQuotaType {
  if (types.includes("BILLING")) return "BILLING";
  if (types.includes("LIMIT_ZERO")) return "LIMIT_ZERO";
  if (types.includes("RPD")) return "RPD";
  if (types.includes("TPM")) return "TPM";
  if (types.includes("RPM")) return "RPM";
  if (types.includes("BURST")) return "BURST";
  return "UNKNOWN";
}

/**
 * Extract structured quota failure details from Google RPC QuotaFailure and ErrorInfo.
 */
export function extractGeminiQuotaFailure(err: unknown): GeminiQuotaFailureInfo | null {
  const details = getErrorDetailsArray(err);
  const errorInfo = extractGeminiErrorInfo(err);
  const violations: GeminiQuotaViolationSummary[] = [];

  for (const detail of details) {
    if (!isRpcDetailType(detail, "google.rpc.QuotaFailure")) continue;
    const rawViolations = detail.violations;
    if (!Array.isArray(rawViolations)) continue;
    for (const v of rawViolations) {
      if (typeof v !== "object" || v === null) continue;
      const rec = v as Record<string, unknown>;
      const rawQuotaValue = rec.quotaValue;
      const quotaValue =
        typeof rawQuotaValue === "string"
          ? rawQuotaValue.trim()
          : typeof rawQuotaValue === "number" && Number.isFinite(rawQuotaValue)
            ? String(rawQuotaValue)
            : undefined;
      violations.push({
        quotaId: typeof rec.quotaId === "string" ? rec.quotaId : undefined,
        quotaMetric: typeof rec.quotaMetric === "string" ? rec.quotaMetric : undefined,
        quotaValue,
        quotaDimensions: extractStringMap(rec.quotaDimensions),
        subject: typeof rec.subject === "string" ? rec.subject : undefined,
        description: typeof rec.description === "string" ? rec.description : undefined,
      });
    }
  }

  const candidateTypes: GeminiQuotaType[] = violations.map(classifySingleQuotaViolation);

  const reasonUpper = errorInfo?.reason?.toUpperCase();
  const metaLimitValue = errorInfo?.metadata?.quota_limit_value?.trim();
  const metaQuotaLimit = (errorInfo?.metadata?.quota_limit ?? "").toLowerCase();

  if (reasonUpper && BILLING_ERROR_REASONS.has(reasonUpper)) {
    candidateTypes.push("BILLING");
  } else if (metaLimitValue === "0") {
    candidateTypes.push("LIMIT_ZERO");
  } else if (metaQuotaLimit) {
    const fromMeta = classifySingleQuotaViolation({ quotaId: metaQuotaLimit });
    if (fromMeta !== "UNKNOWN") {
      candidateTypes.push(fromMeta);
    }
  } else if (reasonUpper === "RATE_LIMIT_EXCEEDED" && violations.length === 0) {
    candidateTypes.push("RPM");
  } else if (
    reasonUpper &&
    (reasonUpper === "QUOTA_EXCEEDED" ||
      reasonUpper === "PROJECT_QUOTA_EXHAUSTED" ||
      reasonUpper === "RESOURCE_EXHAUSTED") &&
    violations.length === 0
  ) {
    candidateTypes.push("UNKNOWN");
  }

  if (violations.length === 0 && candidateTypes.length === 0) {
    return null;
  }

  const quotaType = pickHighestPrecedenceQuotaType(candidateTypes);
  const retryable = quotaType === "RPM" || quotaType === "TPM" || quotaType === "BURST";

  return {
    quotaType,
    retryable,
    violations,
    ...(errorInfo?.reason ? { errorInfoReason: errorInfo.reason } : {}),
    ...(errorInfo?.domain ? { errorInfoDomain: errorInfo.domain } : {}),
  };
}

function isStructuredContentBlockedError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const rec = err as Record<string, unknown>;
  const response = rec.response;
  if (typeof response !== "object" || response === null) return false;
  const respRec = response as Record<string, unknown>;
  const hasCandidates = Array.isArray(respRec.candidates);
  const hasPromptFeedback =
    typeof respRec.promptFeedback === "object" && respRec.promptFeedback !== null;
  if (!hasCandidates && !hasPromptFeedback) return false;

  if (hasPromptFeedback) {
    const pf = respRec.promptFeedback as Record<string, unknown>;
    if (typeof pf.blockReason === "string" && pf.blockReason.length > 0) return true;
  }
  if (hasCandidates) {
    const first = (respRec.candidates as unknown[])[0];
    if (typeof first === "object" && first !== null) {
      const finishReason = (first as Record<string, unknown>).finishReason;
      if (
        finishReason === "SAFETY" ||
        finishReason === "RECITATION" ||
        finishReason === "LANGUAGE" ||
        finishReason === "PROHIBITED_CONTENT" ||
        finishReason === "SPII" ||
        finishReason === "BLOCKLIST"
      ) {
        return true;
      }
    }
  }

  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  return msg.includes("blocked") || msg.includes("safety") || msg.includes("recitation");
}

function isVerifiedTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const lower = err.message.toLowerCase();
  const rawCode = (err as { code?: unknown }).code;
  const code = typeof rawCode === "string" ? rawCode.toLowerCase() : "";
  const combined = `${lower} ${code}`;
  return (
    combined.includes("econnreset") ||
    combined.includes("etimedout") ||
    combined.includes("eai_again") ||
    combined.includes("econnrefused") ||
    combined.includes("und_err_connect_timeout") ||
    combined.includes("und_err_socket") ||
    combined.includes("socket hang up") ||
    combined.includes("fetch failed")
  );
}

function isClassificationObject(value: unknown): value is GeminiErrorClassification {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.category === "string" &&
    typeof rec.retryable === "boolean" &&
    typeof rec.httpStatus === "number" &&
    typeof rec.code === "string" &&
    typeof rec.userMessage === "string"
  );
}

export function retryMsToSeconds(ms: number | undefined): number | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
  return Math.max(0, Math.ceil(ms / 1000));
}

export function classifyGeminiError(err: unknown): GeminiErrorClassification {
  if (typeof err === "object" && err !== null) {
    const preClassified = (err as { classification?: unknown }).classification;
    if (isClassificationObject(preClassified)) {
      return { ...preClassified };
    }
  }

  if (isGeminiAbortError(err)) {
    return {
      category: "ABORTED",
      retryable: false,
      httpStatus: 499,
      code: "REQUEST_ABORTED",
      userMessage: "คำขอถูกยกเลิกแล้ว",
    };
  }

  if (isGeminiQueueOverflowError(err)) {
    return {
      category: "QUEUE_OVERLOADED",
      retryable: false,
      httpStatus: 503,
      code: "QUEUE_OVERLOADED",
      userMessage:
        err instanceof Error && err.message
          ? err.message
          : "มีคำขอรอคิวประมวลผลจำนวนมาก กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
    };
  }

  if (isGeminiQueueTimeoutError(err)) {
    return {
      category: "QUEUE_TIMEOUT",
      retryable: false,
      httpStatus: 504,
      code: "QUEUE_TIMEOUT",
      userMessage:
        err instanceof Error && err.message
          ? err.message
          : "รอคิวประมวลผล Gemini นานเกินกำหนด กรุณาลองใหม่อีกครั้ง",
    };
  }

  if (
    err instanceof GeminiTimeoutError ||
    (err instanceof Error && err.name === "GeminiTimeoutError")
  ) {
    return {
      category: "REQUEST_TIMEOUT",
      retryable: false,
      httpStatus: 504,
      code: "TIMEOUT",
      userMessage:
        err instanceof Error && err.message
          ? err.message
          : "การเชื่อมต่อไปยัง Gemini API ใช้เวลานานเกินกำหนด",
    };
  }

  if (
    err instanceof GeminiConfigError ||
    err instanceof InvalidQuotaConfigError ||
    (err instanceof Error &&
      (err.name === "GeminiConfigError" || err.name === "InvalidQuotaConfigError"))
  ) {
    const rawMsg = err instanceof Error ? err.message : "";
    const isMissingKey = rawMsg.includes("GEMINI_API_KEY");
    return {
      category: "AUTH_ERROR",
      retryable: false,
      httpStatus: 500,
      code: "CONFIG_ERROR",
      userMessage: isMissingKey
        ? "เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า GEMINI_API_KEY กรุณาตรวจสอบไฟล์ .env.local"
        : rawMsg || "ค่าคอนฟิกเซิร์ฟเวอร์สำหรับ Gemini API ไม่ถูกต้อง",
    };
  }

  if (
    err instanceof GeminiTranslationError ||
    (err instanceof Error && err.name === "GeminiTranslationError")
  ) {
    return {
      category: "UNKNOWN_ERROR",
      retryable: false,
      httpStatus: 502,
      code: "TRANSLATION_FAILED",
      userMessage:
        err instanceof Error && err.message
          ? err.message
          : "เกิดข้อผิดพลาดในการแปลข้อความจาก Gemini API",
    };
  }

  if (isStructuredContentBlockedError(err)) {
    return {
      category: "CONTENT_BLOCKED",
      retryable: false,
      httpStatus: 422,
      code: "CONTENT_BLOCKED",
      userMessage: "เนื้อหาไม่สามารถประมวลผลได้เนื่องจากถูกจำกัดโดยนโยบายความปลอดภัยของ Gemini",
    };
  }

  const rawStatus =
    typeof err === "object" && err !== null ? (err as { status?: unknown }).status : undefined;
  let upstreamStatus =
    typeof rawStatus === "number" && Number.isInteger(rawStatus) ? rawStatus : undefined;
  if (upstreamStatus === undefined) {
    const parsedJson = tryParseApiErrorJson(err);
    const innerCode =
      parsedJson && typeof parsedJson.error === "object" && parsedJson.error !== null
        ? (parsedJson.error as Record<string, unknown>).code
        : parsedJson?.code;
    if (typeof innerCode === "number" && Number.isInteger(innerCode)) {
      upstreamStatus = innerCode;
    }
  }
  const retryAfterMs = extractGeminiRetryDelay(err) ?? undefined;
  const retryAfterSeconds = retryMsToSeconds(retryAfterMs);
  const errorInfo = extractGeminiErrorInfo(err);
  const quotaFailure = extractGeminiQuotaFailure(err) ?? undefined;
  const reasonUpper = errorInfo?.reason?.toUpperCase();
  const rawMessage = err instanceof Error ? err.message : "";

  // Auth / API Key / Permission checks (note: Gemini often returns HTTP 400 with API_KEY_INVALID)
  if (
    upstreamStatus === 401 ||
    (reasonUpper !== undefined && AUTH_INVALID_KEY_REASONS.has(reasonUpper)) ||
    ((upstreamStatus === 400 || upstreamStatus === 403 || upstreamStatus === undefined) &&
      (rawMessage.includes("API_KEY_INVALID") || rawMessage.includes("API key not valid")))
  ) {
    return {
      category: "AUTH_ERROR",
      retryable: false,
      httpStatus: 401,
      code: "INVALID_API_KEY",
      userMessage: "API Key ของ Gemini ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน กรุณาตรวจสอบใน .env.local",
      ...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
    };
  }

  // Billing / Limit Zero explicitly reported via QuotaFailure or ErrorInfo (e.g. HTTP 403 or 429)
  if (quotaFailure?.quotaType === "BILLING" || quotaFailure?.quotaType === "LIMIT_ZERO") {
    const isForbidden = upstreamStatus === 403;
    return {
      category: "QUOTA_LIMIT_ZERO",
      retryable: false,
      httpStatus: isForbidden ? 403 : 429,
      code: isForbidden ? "PERMISSION_DENIED" : "QUOTA_EXHAUSTED",
      userMessage:
        quotaFailure.quotaType === "BILLING"
          ? "บัญชีหรือโปรเจกต์ Gemini API ยังไม่เปิดใช้งานการเรียกเก็บเงินหรือถูกจำกัดสิทธิ์การใช้งาน"
          : "โควตาการใช้งาน Gemini API สำหรับโปรเจกต์หรือโมเดลนี้มีค่าเป็น 0 ไม่สามารถส่งคำขอได้",
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      ...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
      quotaFailure,
    };
  }

  if (
    upstreamStatus === 403 ||
    (reasonUpper !== undefined && AUTH_PERMISSION_REASONS.has(reasonUpper))
  ) {
    return {
      category: "AUTH_ERROR",
      retryable: false,
      httpStatus: 403,
      code: "PERMISSION_DENIED",
      userMessage: "ไม่มีสิทธิ์เข้าถึงบริการหรือโมเดล Gemini API นี้ กรุณาตรวจสอบสิทธิ์ของ API Key",
      ...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
    };
  }

  if (upstreamStatus === 404) {
    return {
      category: "MODEL_NOT_FOUND",
      retryable: false,
      httpStatus: 404,
      code: "MODEL_NOT_FOUND",
      userMessage: "ไม่พบโมเดล Gemini ที่ระบุในระบบ กรุณาตรวจสอบค่า GEMINI_MODEL ใน .env.local",
      upstreamStatus: 404,
    };
  }

  if (upstreamStatus === 400 || upstreamStatus === 422) {
    return {
      category: "INVALID_REQUEST",
      retryable: false,
      httpStatus: upstreamStatus,
      code: "INVALID_REQUEST",
      userMessage: "คำขอที่ส่งไปยัง Gemini API ไม่ถูกต้องหรือไม่รองรับเนื้อหานี้",
      upstreamStatus,
    };
  }

  if (
    upstreamStatus === 429 ||
    err instanceof GeminiRateLimitError ||
    (err instanceof Error && err.name === "GeminiRateLimitError")
  ) {
    if (quotaFailure?.quotaType === "RPD") {
      return {
        category: "QUOTA_EXHAUSTED_DAILY",
        retryable: false,
        httpStatus: 429,
        code: "QUOTA_EXHAUSTED",
        userMessage:
          "โควตาการใช้งาน Gemini API ประจำวันหมดแล้ว กรุณารอรีเซ็ตโควตาหรือตรวจสอบแผนการใช้งาน",
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        ...(upstreamStatus !== undefined ? { upstreamStatus } : { upstreamStatus: 429 }),
        quotaFailure,
      };
    }

    const hasVerifiedTransientEvidence =
      (quotaFailure !== undefined && quotaFailure.retryable) ||
      (quotaFailure === undefined && retryAfterMs !== undefined);

    if (hasVerifiedTransientEvidence) {
      return {
        category: "RATE_LIMIT_TRANSIENT",
        retryable: true,
        httpStatus: 429,
        code: "RATE_LIMITED",
        userMessage:
          "เรียกใช้ Gemini API ถี่เกินกำหนดชั่วคราว (Rate Limit) กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        ...(upstreamStatus !== undefined ? { upstreamStatus } : { upstreamStatus: 429 }),
        ...(quotaFailure ? { quotaFailure } : {}),
      };
    }

    // Unknown or unverified HTTP 429 quota failure -> conservative fail-fast (no blind retry)
    return {
      category: "QUOTA_EXHAUSTED_DAILY",
      retryable: false,
      httpStatus: 429,
      code: "QUOTA_EXHAUSTED",
      userMessage:
        "โควตาการเรียกใช้ Gemini API เต็ม กรุณารอสักครู่หรือตรวจสอบโควตาการใช้งานของคุณ",
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      ...(upstreamStatus !== undefined ? { upstreamStatus } : { upstreamStatus: 429 }),
      ...(quotaFailure ? { quotaFailure } : {}),
    };
  }

  if (upstreamStatus === 503 || upstreamStatus === 502 || upstreamStatus === 504) {
    return {
      category: "SERVICE_UNAVAILABLE",
      retryable: true,
      httpStatus: 503,
      code: "SERVICE_UNAVAILABLE",
      userMessage: "บริการ Gemini API ไม่พร้อมใช้งานชั่วคราว กรุณาลองใหม่อีกครั้งในอีกสักครู่",
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      upstreamStatus,
    };
  }

  if (upstreamStatus === undefined && isVerifiedTransientNetworkError(err)) {
    return {
      category: "SERVICE_UNAVAILABLE",
      retryable: true,
      httpStatus: 503,
      code: "SERVICE_UNAVAILABLE",
      userMessage: "ไม่สามารถเชื่อมต่อเครือข่ายไปยัง Gemini API ได้ชั่วคราว กรุณาลองใหม่อีกครั้ง",
    };
  }

  return {
    category: "UNKNOWN_ERROR",
    retryable: false,
    httpStatus: 502,
    code: "UPSTREAM_ERROR",
    userMessage: "เกิดข้อผิดพลาดในการประมวลผลจาก Gemini API กรุณาลองใหม่อีกครั้ง",
    ...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
  };
}

export function isGeminiRateLimitError(err: unknown): boolean {
  if (!err || isGeminiQueueOverflowError(err)) return false;
  const { category } = classifyGeminiError(err);
  return (
    category === "RATE_LIMIT_TRANSIENT" ||
    category === "QUOTA_EXHAUSTED_DAILY" ||
    category === "QUOTA_LIMIT_ZERO"
  );
}

export function logGeminiError(context: {
  task: GeminiTaskKind;
  classification: GeminiErrorClassification;
  attempt?: number;
  requestId?: string;
}): void {
  const payload: Record<string, unknown> = {
    task: context.task,
    category: context.classification.category,
    code: context.classification.code,
    httpStatus: context.classification.httpStatus,
    retryable: context.classification.retryable,
  };
  if (context.classification.upstreamStatus !== undefined) {
    payload.upstreamStatus = context.classification.upstreamStatus;
  }
  if (context.classification.retryAfterSeconds !== undefined) {
    payload.retryAfterSeconds = context.classification.retryAfterSeconds;
  }
  if (context.classification.quotaFailure?.quotaType) {
    payload.quotaType = context.classification.quotaFailure.quotaType;
  }
  if (context.attempt !== undefined) {
    payload.attempt = context.attempt;
  }
  if (context.requestId) {
    payload.requestId = context.requestId;
  }
  console.error("[GeminiError]", JSON.stringify(payload));
}

export function toSanitizedGeminiError(
  classification: GeminiErrorClassification,
  originalErr: unknown
): Error {
  if (
    originalErr instanceof GeminiConfigError ||
    originalErr instanceof GeminiTimeoutError ||
    originalErr instanceof GeminiTranslationError ||
    originalErr instanceof GeminiAbortError
  ) {
    return originalErr;
  }
  if (
    classification.category === "RATE_LIMIT_TRANSIENT" ||
    classification.category === "QUOTA_EXHAUSTED_DAILY" ||
    classification.category === "QUOTA_LIMIT_ZERO"
  ) {
    return new GeminiRateLimitError(classification.userMessage, classification);
  }
  return new GeminiProviderError(classification);
}

export function computeRetryDelayMs(attempt: number, providerRetryAfterMs?: number): number {
  if (providerRetryAfterMs !== undefined) {
    return Math.min(MAX_BACKOFF_MS, Math.max(0, providerRetryAfterMs));
  }
  const exponentialWithJitter =
    RETRY_BASE_DELAY_MS * Math.pow(2, attempt) +
    Math.floor(Math.random() * RETRY_JITTER_MS);
  return Math.min(MAX_BACKOFF_MS, exponentialWithJitter);
}

