import { createHash } from "node:crypto";
import {
  GoogleGenAI,
  Type,
  type GenerateContentConfig,
  type GenerateContentResponse,
  type GenerateContentResponseUsageMetadata,
  type Schema,
} from "@google/genai";

type UsageMetadata = GenerateContentResponseUsageMetadata;
import { SourceLanguage, TranslationResult } from "./types";
import {
  MAX_CONTEXT_SENTENCE_LENGTH,
  MAX_CONTEXT_SENTENCES,
  ModelTranslationOutput,
  ModelTranslationOutputSchema,
  SourceLanguageChoiceType,
} from "./schemas";
import {
  DEFAULT_MAX_RETRIES,
  GeminiRateLimiterStore,
  GeminiRateLimiterTelemetry,
  InvalidQuotaConfigError,
  LocalRateLimitReason,
  MAX_ALLOWED_RETRIES,
  QuotaConfig,
  QuotaPartitionScope,
  QuotaPartitionStats,
  RateLimitReservationHandle,
  RateLimitReserveResult,
  ReadOnlyQuotaPartitionDiagnostics,
  ReadOnlyRateLimiterDiagnostics,
  ReadOnlyTokenReconciliationTelemetry,
  RpdWindowMode,
  TokenBudgetEstimate,
  createInitialRateLimiterStore,
  ensureRateLimiterStoreInPlace,
  estimateTaskTokenBudget,
  estimateTextTokens,
  getRateLimiterTelemetrySnapshot,
  inspectRateLimitAvailability,
  isRateLimiterStoreLike,
  isRateLimiterStoreQrl4Ready,
  peekRateLimiterDiagnostics,
  readQuotaConfig,
  readQuotaConfigSafe,
  recordLocalRateLimitRejection,
  recordLocalRateLimitWait,
  recordPartitionOutboundSuccess,
  recordTransientRateLimitCooldownWithMeta,
  resolveQuotaPartition,
  tryReserveRateBudget,
} from "./gemini-rate-limiter";

export type {
  GeminiRateLimiterStore,
  GeminiRateLimiterTelemetry,
  ImageDimensions,
  ImageEstimationMethod,
  LocalRateLimitReason,
  QuotaConfig,
  QuotaPartitionIdentity,
  QuotaPartitionScope,
  QuotaPartitionStats,
  ReadOnlyQuotaPartitionDiagnostics,
  ReadOnlyRateLimiterDiagnostics,
  ReadOnlyTokenReconciliationTelemetry,
  RpdWindowMode,
  TokenBudgetEstimate,
} from "./gemini-rate-limiter";
export {
  DEFAULT_MAX_RETRIES,
  DEFAULT_OCR_FALLBACK_IMAGE_TOKENS,
  GEMINI_IMAGE_TILE_EDGE_PX,
  GEMINI_IMAGE_TILE_TOKENS,
  GEMINI_SMALL_IMAGE_MAX_EDGE_PX,
  HARD_MAX_QUOTA_PARTITIONS,
  MAX_ALLOWED_RETRIES,
  MAX_IMAGE_DIMENSION_PX,
  MAX_QUOTA_PARTITIONS,
  MAX_SUPPORTED_DATE_MS,
  PACIFIC_TIMEZONE,
  RPD_WINDOW_MS,
  RPM_WINDOW_MS,
  TPM_WINDOW_MS,
  estimateImageInputTokensFromDimensions,
  estimateTaskTokenBudget,
  estimateTextTokens,
  getPacificDayKey,
  msUntilNextPacificMidnight,
  parseImageDimensions,
  readQuotaConfig,
  resolveQuotaPartition,
} from "./gemini-rate-limiter";

// Server-only. Never import this file from a "use client" component.
export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
export const GEMINI_API_VERSION = process.env.GEMINI_API_VERSION?.trim() || "v1beta";
export const DEFAULT_TIMEOUT_MS = 25000; // 25 seconds timeout
export const DEFAULT_STATUS_TIMEOUT_MS = 10000; // 10 seconds timeout for connectivity probe
export const MAX_QUEUE_WAIT_MS = 15000; // 15 seconds max queue wait
export const STATUS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes status cache TTL
export const GEMINI_RUNTIME_STATE_VERSION = "qrl3-v1";
export const GEMINI_TELEMETRY_SCHEMA_VERSION = "qrl4-v1";
export const DIAGNOSTIC_EVENT_BUFFER_CAPACITY = 200;

const SCHEMA_CACHE_VERSION = "scm4-v1";
const MAX_CONCURRENT_REQUESTS = 2;
const MAX_QUEUE_SIZE = 20;
const MAX_RETRIES = DEFAULT_MAX_RETRIES;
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

export interface GeminiStatusResult {
  connected: boolean;
  model?: string;
  reason?: GeminiStatusFailureReason;
  message?: string;
  cached: boolean;
  telemetry: GeminiTelemetrySnapshot;
}

export type GeminiDiagnosticEventType =
  | "REQUEST_COMPLETED"
  | "REQUEST_FAILED"
  | "VALIDATION_FAILED"
  | "CACHE_HIT"
  | "DEDUP_HIT"
  | "QUEUE_TIMEOUT"
  | "QUEUE_OVERFLOW"
  | "RATE_LIMIT_WAIT"
  | "RATE_LIMIT_REJECTED"
  | "COOLDOWN_ACTIVATED"
  | "COOLDOWN_EXTENDED"
  | "COOLDOWN_REJECTED"
  | "RETRY_SCHEDULED"
  | "REQUEST_TIMEOUT"
  | "CLIENT_ABORTED"
  | "PROVIDER_ERROR";

export type GeminiDiagnosticOutcome =
  | "success"
  | "failure"
  | "aborted"
  | "queued"
  | "throttled"
  | "retry"
  | "info";

export interface GeminiDiagnosticEvent {
  readonly timestamp: string;
  readonly eventType: GeminiDiagnosticEventType;
  readonly requestType: GeminiTaskKind;
  readonly outcome: GeminiDiagnosticOutcome;
  readonly durationMs: number | null;
  readonly attempt: number | null;
  readonly errorCategory: GeminiErrorCategory | null;
  readonly statusCode: number | null;
  readonly reason: string | null;
}

export interface ReadOnlyDiagnosticEventsSnapshot {
  readonly capacity: number;
  readonly count: number;
  readonly totalRecorded: number;
  readonly totalDropped: number;
  readonly events: readonly GeminiDiagnosticEvent[];
}

export interface ReadOnlyLatencyDistribution {
  readonly count: number;
  readonly totalMs: number;
  readonly minMs: number | null;
  readonly maxMs: number | null;
  readonly averageMs: number;
  readonly buckets: {
    readonly le100ms: number;
    readonly le500ms: number;
    readonly le1000ms: number;
    readonly le3000ms: number;
    readonly le10000ms: number;
    readonly gt10000ms: number;
  };
}

export interface ReadOnlyRequestLifecycleTelemetry {
  readonly available: true;
  readonly requestsReceived: number;
  readonly validationFailed: number;
  readonly cacheChecked: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly dedupChecked: number;
  readonly dedupSubscribersJoined: number;
  readonly queueEnqueued: number;
  readonly concurrencyAdmissions: number;
  readonly rateBudgetReservations: number;
  readonly geminiDispatches: number;
  readonly initialDispatches: number;
  readonly retryDispatches: number;
  readonly responsesReceived: number;
  readonly tokenReconciliations: number;
  readonly completed: number;
  readonly completedFromCache: number;
  readonly completedFromDedup: number;
  readonly completedFromUpstream: number;
  readonly failed: number;
  readonly queueOverflow: number;
  readonly queueTimeout: number;
  readonly rateLimitRejected: number;
  readonly cooldownRejected: number;
  readonly requestTimeout: number;
  readonly providerError: number;
  readonly otherFailed: number;
  readonly aborted: number;
  readonly abortedPreDispatch: number;
  readonly abortedPostDispatch: number;
  readonly latency: ReadOnlyLatencyDistribution;
}

export interface ReadOnlyQueueDiagnostics {
  readonly queueCurrentDepth: number;
  readonly queueMaxDepth: number;
  readonly queueTotalEnqueued: number;
  readonly queueTotalCompleted: number;
  readonly queueTimeoutErrors: number;
  readonly queueOverflowErrors: number;
  readonly queueCancelled: number;
  readonly queueWaitTotalMs: number;
  readonly queueWaitMaxMs: number;
  readonly queueWaitAverageMs: number;
  readonly activeConcurrency: number;
  readonly maxConcurrencyObserved: number;
}

export interface ReadOnlyCacheStats {
  readonly entries: number;
  readonly maxEntries: number;
  readonly ttlMs: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly expiredEvictions: number;
  readonly hitRate: number;
}

export interface ReadOnlyCacheDiagnostics {
  readonly totalEntries: number;
  readonly totalHits: number;
  readonly totalMisses: number;
  readonly totalEvictions: number;
  readonly totalExpiredEvictions: number;
  readonly hitRate: number;
  readonly caches: {
    readonly translation: ReadOnlyCacheStats | null;
    readonly vocabulary: ReadOnlyCacheStats | null;
    readonly ocr: ReadOnlyCacheStats | null;
    readonly statusCacheActive: boolean;
    readonly statusCacheRemainingMs: number;
  };
}

export interface ReadOnlyRuntimeMemorySnapshot {
  readonly available: boolean;
  readonly sampledAtIso: string;
  readonly rssBytes: number | null;
  readonly heapUsedBytes: number | null;
  readonly heapTotalBytes: number | null;
  readonly externalBytes: number | null;
  readonly arrayBuffersBytes: number | null;
  readonly uptimeSeconds: number | null;
  readonly activeConcurrency: number;
  readonly queueDepth: number;
  readonly observationalNote: string;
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
  rateLimiter?: GeminiRateLimiterTelemetry;
  telemetryVersion?: string;
  requestLifecycle?: ReadOnlyRequestLifecycleTelemetry;
  queueDiagnostics?: ReadOnlyQueueDiagnostics;
  tokenReconciliation?: ReadOnlyTokenReconciliationTelemetry;
  cacheDiagnostics?: ReadOnlyCacheDiagnostics;
  runtimeMemory?: ReadOnlyRuntimeMemorySnapshot;
}

export interface ReadOnlyGeminiTelemetrySnapshot {
  readonly capturedAtIso: string;
  readonly telemetryVersion: string;
  readonly initialized: boolean;
  readonly runtime: {
    readonly version: string | null;
    readonly expectedVersion: string;
    readonly model: string;
    readonly activeConcurrency: number;
    readonly maxConcurrency: number;
    readonly queuedRequests: number;
    readonly maxQueueSize: number;
    readonly inFlightRequests: number;
  };
  readonly rateLimit: {
    readonly configValid: boolean;
    readonly processLocalOnly: true;
    readonly currentModel: string;
    readonly partitionScope: QuotaPartitionScope;
    readonly partitionCount: number;
    readonly rpdWindowMode: RpdWindowMode;
    readonly rpm: {
      readonly configured: boolean;
      readonly limit: number | null;
      readonly current: number;
      readonly remaining: number | null;
      readonly waits: number;
      readonly waitTotalMs: number;
      readonly rejections: number;
    };
    readonly tpm: {
      readonly configured: boolean;
      readonly limit: number | null;
      readonly current: number;
      readonly remaining: number | null;
      readonly waits: number;
      readonly waitTotalMs: number;
      readonly rejections: number;
      readonly reconciliationCount: number;
    };
    readonly rpd: {
      readonly configured: boolean;
      readonly limit: number | null;
      readonly current: number;
      readonly remaining: number | null;
      readonly currentDayKey: string;
      readonly msUntilReset: number;
      readonly rejections: number;
    };
    readonly cooldown: {
      readonly active: boolean;
      readonly remainingMs: number;
      readonly expiresAtIso: string | null;
      readonly consecutiveTransient429s: number;
      readonly activations: number;
      readonly extensions: number;
      readonly rejections: number;
      readonly waits: number;
      readonly waitTotalMs: number;
    };
    readonly rateLimitWaits: number;
    readonly localRateLimitRejections: number;
    readonly partitions: readonly ReadOnlyQuotaPartitionDiagnostics[];
  };
  readonly tokens: {
    readonly activeTokenReservations: number;
    readonly outstandingReservationCount: number;
    readonly estimatedInputTokens: number;
    readonly actualInputTokens: number;
    readonly promptTokens: number;
    readonly candidateTokens: number;
    readonly totalTokens: number;
  };
  readonly tokenReconciliation: ReadOnlyTokenReconciliationTelemetry;
  readonly retryAndCooldown: {
    readonly maxRetriesConfigured: boolean;
    readonly configuredMaxRetries: number | null;
    readonly effectiveMaxRetries: number | null;
    readonly statusMaxRetries: 0;
    readonly retries: number;
    readonly rateLimitErrors: number;
    readonly consecutiveTransient429s: number;
    readonly cooldownActive: boolean;
    readonly cooldownRemainingMs: number;
    readonly cooldownExpiresAtIso: string | null;
  };
  readonly requests: {
    readonly totalRequests: number;
    readonly geminiCalls: number;
    readonly cacheHits: number;
    readonly inFlightDedupHits: number;
    readonly abortedRequests: number;
    readonly tasks: {
      readonly translation: number;
      readonly vocabulary: number;
      readonly ocr: number;
      readonly status: number;
    };
    readonly outcomeCountersAvailable: false;
  };
  readonly requestLifecycle: ReadOnlyRequestLifecycleTelemetry;
  readonly queueDiagnostics: ReadOnlyQueueDiagnostics;
  readonly caches: {
    readonly translation: ReadOnlyCacheStats | null;
    readonly vocabulary: ReadOnlyCacheStats | null;
    readonly ocr: ReadOnlyCacheStats | null;
    readonly statusCacheActive: boolean;
    readonly statusCacheRemainingMs: number;
  };
  readonly cacheDiagnostics: ReadOnlyCacheDiagnostics;
  readonly runtimeMemory: ReadOnlyRuntimeMemorySnapshot;
  readonly diagnosticEvents: ReadOnlyDiagnosticEventsSnapshot;
}

interface CacheStore<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  peekStats?(now?: number): Partial<ReadOnlyCacheStats> & {
    readonly entries: number;
    readonly maxEntries: number;
    readonly ttlMs: number;
  };
}

interface StatusCacheEntry {
  keyFingerprint: string;
  model: string;
  expiresAt: number;
}

interface QueuedWaiter {
  grant: () => boolean;
  cleanup: () => void;
  resolve?: (release: () => void) => void;
}

interface InFlightEntry<T> {
  promise: Promise<T>;
  sharedController: AbortController;
  subscribers: Set<symbol>;
  dispatchedOnce: boolean;
}

interface MutableLatencyStats {
  count: number;
  totalMs: number;
  minMs: number | null;
  maxMs: number | null;
  buckets: {
    le100ms: number;
    le500ms: number;
    le1000ms: number;
    le3000ms: number;
    le10000ms: number;
    gt10000ms: number;
  };
}

interface MutableLifecycleCounters {
  requestsReceived: number;
  validationFailed: number;
  cacheChecked: number;
  cacheHits: number;
  cacheMisses: number;
  dedupChecked: number;
  dedupSubscribersJoined: number;
  queueEnqueued: number;
  concurrencyAdmissions: number;
  rateBudgetReservations: number;
  geminiDispatches: number;
  initialDispatches: number;
  retryDispatches: number;
  responsesReceived: number;
  completed: number;
  completedFromCache: number;
  completedFromDedup: number;
  completedFromUpstream: number;
  failed: number;
  queueOverflow: number;
  queueTimeout: number;
  rateLimitRejected: number;
  cooldownRejected: number;
  requestTimeout: number;
  providerError: number;
  otherFailed: number;
  aborted: number;
  abortedPreDispatch: number;
  abortedPostDispatch: number;
  latency: MutableLatencyStats;
}

interface MutableQueueCounters {
  queueMaxDepth: number;
  queueTotalEnqueued: number;
  queueTotalCompleted: number;
  queueTimeoutErrors: number;
  queueOverflowErrors: number;
  queueCancelled: number;
  queueWaitSamples: number;
  queueWaitTotalMs: number;
  queueWaitMaxMs: number;
  maxConcurrencyObserved: number;
}

const VALID_DIAGNOSTIC_EVENT_TYPES: ReadonlySet<string> = new Set<GeminiDiagnosticEventType>([
  "REQUEST_COMPLETED",
  "REQUEST_FAILED",
  "VALIDATION_FAILED",
  "CACHE_HIT",
  "DEDUP_HIT",
  "QUEUE_TIMEOUT",
  "QUEUE_OVERFLOW",
  "RATE_LIMIT_WAIT",
  "RATE_LIMIT_REJECTED",
  "COOLDOWN_ACTIVATED",
  "COOLDOWN_EXTENDED",
  "COOLDOWN_REJECTED",
  "RETRY_SCHEDULED",
  "REQUEST_TIMEOUT",
  "CLIENT_ABORTED",
  "PROVIDER_ERROR",
]);

const VALID_DIAGNOSTIC_OUTCOMES: ReadonlySet<string> = new Set<GeminiDiagnosticOutcome>([
  "success",
  "failure",
  "aborted",
  "queued",
  "throttled",
  "retry",
  "info",
]);

const VALID_DIAGNOSTIC_TASKS: ReadonlySet<string> = new Set<GeminiTaskKind>([
  "translation",
  "vocabulary",
  "ocr",
  "status",
]);

const VALID_ERROR_CATEGORIES: ReadonlySet<string> = new Set<GeminiErrorCategory>([
  "RATE_LIMIT_TRANSIENT",
  "QUOTA_EXHAUSTED_DAILY",
  "QUOTA_LIMIT_ZERO",
  "SERVICE_UNAVAILABLE",
  "AUTH_ERROR",
  "MODEL_NOT_FOUND",
  "INVALID_REQUEST",
  "CONTENT_BLOCKED",
  "QUEUE_OVERLOADED",
  "QUEUE_TIMEOUT",
  "REQUEST_TIMEOUT",
  "ABORTED",
  "UNKNOWN_ERROR",
]);

const SAFE_DIAGNOSTIC_REASONS: ReadonlySet<string> = new Set([
  "RPM",
  "TPM",
  "RPD",
  "COOLDOWN",
  "cache_hit",
  "dedup_hit",
  "upstream_ok",
  "pre_dispatch",
  "post_dispatch",
  "invalid_json",
  "validation_error",
  "invalid_request",
  "missing_image",
  "unsupported_type",
  "file_too_large",
  "retry_backoff",
  "cooldown_activated",
  "cooldown_extended",
  "queue_timeout",
  "queue_overflow",
  "request_timeout",
  "exceeds_window",
  "provider_error",
  "unknown",
]);

export interface DiagnosticEventInput {
  timestamp?: string;
  eventType: GeminiDiagnosticEventType;
  requestType: GeminiTaskKind;
  outcome: GeminiDiagnosticOutcome;
  durationMs?: number | null;
  attempt?: number | null;
  errorCategory?: GeminiErrorCategory | null;
  statusCode?: number | null;
  reason?: string | null;
}

function sanitizeDiagnosticReason(reason: unknown): string | null {
  if (typeof reason !== "string" || !reason) return null;
  if (SAFE_DIAGNOSTIC_REASONS.has(reason)) {
    return reason;
  }
  return "redacted";
}

function sanitizeDiagnosticEvent(input: unknown): GeminiDiagnosticEvent | null {
  if (typeof input !== "object" || input === null) return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.eventType !== "string" || !VALID_DIAGNOSTIC_EVENT_TYPES.has(raw.eventType)) {
    return null;
  }
  if (typeof raw.requestType !== "string" || !VALID_DIAGNOSTIC_TASKS.has(raw.requestType)) {
    return null;
  }
  if (typeof raw.outcome !== "string" || !VALID_DIAGNOSTIC_OUTCOMES.has(raw.outcome)) {
    return null;
  }

  let timestamp: string;
  if (typeof raw.timestamp === "string" && !Number.isNaN(Date.parse(raw.timestamp))) {
    timestamp = new Date(raw.timestamp).toISOString();
  } else {
    timestamp = new Date().toISOString();
  }

  const durationMs =
    typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs) && raw.durationMs >= 0
      ? Math.round(raw.durationMs)
      : null;
  const attempt =
    typeof raw.attempt === "number" && Number.isInteger(raw.attempt) && raw.attempt >= 0
      ? raw.attempt
      : null;
  const errorCategory =
    typeof raw.errorCategory === "string" && VALID_ERROR_CATEGORIES.has(raw.errorCategory)
      ? (raw.errorCategory as GeminiErrorCategory)
      : null;
  const statusCode =
    typeof raw.statusCode === "number" &&
    Number.isInteger(raw.statusCode) &&
    raw.statusCode >= 100 &&
    raw.statusCode <= 599
      ? raw.statusCode
      : null;
  const reason = sanitizeDiagnosticReason(raw.reason);

  return {
    timestamp,
    eventType: raw.eventType as GeminiDiagnosticEventType,
    requestType: raw.requestType as GeminiTaskKind,
    outcome: raw.outcome as GeminiDiagnosticOutcome,
    durationMs,
    attempt,
    errorCategory,
    statusCode,
    reason,
  };
}

/**
 * Fixed-capacity O(1) circular ring buffer for sanitized diagnostic events.
 * Strictly allowlists safe metadata primitives and overwrites oldest entries FIFO when full.
 */
export class BoundedDiagnosticEventBuffer {
  private readonly capacity: number;
  private readonly slots: Array<GeminiDiagnosticEvent | undefined>;
  private head = 0;
  private size = 0;
  private totalRecorded = 0;
  private totalDropped = 0;

  constructor(capacity = DIAGNOSTIC_EVENT_BUFFER_CAPACITY) {
    const safeCapacity =
      typeof capacity === "number" && Number.isInteger(capacity) && capacity > 0
        ? Math.min(capacity, 2000)
        : DIAGNOSTIC_EVENT_BUFFER_CAPACITY;
    this.capacity = safeCapacity;
    this.slots = new Array<GeminiDiagnosticEvent | undefined>(safeCapacity);
  }

  push(input: DiagnosticEventInput | Record<string, unknown>): boolean {
    try {
      const sanitized = sanitizeDiagnosticEvent(input);
      if (!sanitized) return false;

      if (this.size < this.capacity) {
        this.slots[(this.head + this.size) % this.capacity] = sanitized;
        this.size += 1;
      } else {
        this.slots[this.head] = sanitized;
        this.head = (this.head + 1) % this.capacity;
        this.totalDropped += 1;
      }
      this.totalRecorded += 1;
      return true;
    } catch {
      return false;
    }
  }

  snapshot(): ReadOnlyDiagnosticEventsSnapshot {
    const events: GeminiDiagnosticEvent[] = [];
    for (let i = 0; i < this.size; i++) {
      const item = this.slots[(this.head + i) % this.capacity];
      if (item) {
        events.push({ ...item });
      }
    }
    return {
      capacity: this.capacity,
      count: events.length,
      totalRecorded: this.totalRecorded,
      totalDropped: this.totalDropped,
      events,
    };
  }
}

export interface KotobaQrl4ObservabilityState {
  schemaVersion: string;
  lifecycle: MutableLifecycleCounters;
  queue: MutableQueueCounters;
  events: BoundedDiagnosticEventBuffer;
}

export interface KotobaGeminiRuntimeState {
  version: string;
  activeConcurrency: number;
  waitQueue: QueuedWaiter[];
  inFlightRequests: Map<string, InFlightEntry<unknown>>;
  translationCache: CacheStore<ModelTranslationOutput>;
  vocabularyCache: CacheStore<TranslationResult>;
  ocrCache: CacheStore<string>;
  statusCache: StatusCacheEntry | null;
  rateLimiter: GeminiRateLimiterStore;
  telemetry: GeminiTelemetrySnapshot;
  observability?: KotobaQrl4ObservabilityState;
}

declare global {
  // eslint-disable-next-line no-var
  var __kotobaGeminiState: KotobaGeminiRuntimeState | undefined;
}

function createInitialLatencyStats(): MutableLatencyStats {
  return {
    count: 0,
    totalMs: 0,
    minMs: null,
    maxMs: null,
    buckets: {
      le100ms: 0,
      le500ms: 0,
      le1000ms: 0,
      le3000ms: 0,
      le10000ms: 0,
      gt10000ms: 0,
    },
  };
}

function createInitialLifecycleCounters(): MutableLifecycleCounters {
  return {
    requestsReceived: 0,
    validationFailed: 0,
    cacheChecked: 0,
    cacheHits: 0,
    cacheMisses: 0,
    dedupChecked: 0,
    dedupSubscribersJoined: 0,
    queueEnqueued: 0,
    concurrencyAdmissions: 0,
    rateBudgetReservations: 0,
    geminiDispatches: 0,
    initialDispatches: 0,
    retryDispatches: 0,
    responsesReceived: 0,
    completed: 0,
    completedFromCache: 0,
    completedFromDedup: 0,
    completedFromUpstream: 0,
    failed: 0,
    queueOverflow: 0,
    queueTimeout: 0,
    rateLimitRejected: 0,
    cooldownRejected: 0,
    requestTimeout: 0,
    providerError: 0,
    otherFailed: 0,
    aborted: 0,
    abortedPreDispatch: 0,
    abortedPostDispatch: 0,
    latency: createInitialLatencyStats(),
  };
}

function createInitialQueueCounters(): MutableQueueCounters {
  return {
    queueMaxDepth: 0,
    queueTotalEnqueued: 0,
    queueTotalCompleted: 0,
    queueTimeoutErrors: 0,
    queueOverflowErrors: 0,
    queueCancelled: 0,
    queueWaitSamples: 0,
    queueWaitTotalMs: 0,
    queueWaitMaxMs: 0,
    maxConcurrencyObserved: 0,
  };
}

function createInitialQrl4Observability(): KotobaQrl4ObservabilityState {
  return {
    schemaVersion: GEMINI_TELEMETRY_SCHEMA_VERSION,
    lifecycle: createInitialLifecycleCounters(),
    queue: createInitialQueueCounters(),
    events: new BoundedDiagnosticEventBuffer(DIAGNOSTIC_EVENT_BUFFER_CAPACITY),
  };
}

const LIFECYCLE_NUMERIC_FIELDS: ReadonlyArray<Exclude<keyof MutableLifecycleCounters, "latency">> = [
  "requestsReceived",
  "validationFailed",
  "cacheChecked",
  "cacheHits",
  "cacheMisses",
  "dedupChecked",
  "dedupSubscribersJoined",
  "queueEnqueued",
  "concurrencyAdmissions",
  "rateBudgetReservations",
  "geminiDispatches",
  "initialDispatches",
  "retryDispatches",
  "responsesReceived",
  "completed",
  "completedFromCache",
  "completedFromDedup",
  "completedFromUpstream",
  "failed",
  "queueOverflow",
  "queueTimeout",
  "rateLimitRejected",
  "cooldownRejected",
  "requestTimeout",
  "providerError",
  "otherFailed",
  "aborted",
  "abortedPreDispatch",
  "abortedPostDispatch",
];

const QUEUE_NUMERIC_FIELDS: ReadonlyArray<keyof MutableQueueCounters> = [
  "queueMaxDepth",
  "queueTotalEnqueued",
  "queueTotalCompleted",
  "queueTimeoutErrors",
  "queueOverflowErrors",
  "queueCancelled",
  "queueWaitSamples",
  "queueWaitTotalMs",
  "queueWaitMaxMs",
  "maxConcurrencyObserved",
];

function isDiagnosticBufferLike(value: unknown): value is BoundedDiagnosticEventBuffer {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as BoundedDiagnosticEventBuffer).push === "function" &&
    typeof (value as BoundedDiagnosticEventBuffer).snapshot === "function"
  );
}

function isQrl4ObservabilityStateLike(value: unknown): value is KotobaQrl4ObservabilityState {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec.schemaVersion !== GEMINI_TELEMETRY_SCHEMA_VERSION) return false;
  if (typeof rec.lifecycle !== "object" || rec.lifecycle === null) return false;
  if (typeof rec.queue !== "object" || rec.queue === null) return false;
  if (!isDiagnosticBufferLike(rec.events)) return false;
  const lc = rec.lifecycle as Record<string, unknown>;
  if (typeof lc.latency !== "object" || lc.latency === null) return false;
  return true;
}

function ensureQrl4ObservabilityInPlace(candidate: unknown): KotobaQrl4ObservabilityState {
  if (typeof candidate !== "object" || candidate === null) {
    return createInitialQrl4Observability();
  }
  const rec = candidate as Record<string, unknown>;
  if (typeof rec.lifecycle !== "object" || rec.lifecycle === null) {
    rec.lifecycle = createInitialLifecycleCounters();
  } else {
    const lc = rec.lifecycle as Record<string, unknown>;
    for (const field of LIFECYCLE_NUMERIC_FIELDS) {
      if (typeof lc[field] !== "number" || !Number.isFinite(lc[field]) || (lc[field] as number) < 0) {
        lc[field] = 0;
      }
    }
    if (typeof lc.latency !== "object" || lc.latency === null) {
      lc.latency = createInitialLatencyStats();
    } else {
      const lat = lc.latency as Record<string, unknown>;
      if (typeof lat.count !== "number" || !Number.isFinite(lat.count) || lat.count < 0) {
        lat.count = 0;
      }
      if (typeof lat.totalMs !== "number" || !Number.isFinite(lat.totalMs) || lat.totalMs < 0) {
        lat.totalMs = 0;
      }
      if (lat.minMs !== null && (typeof lat.minMs !== "number" || !Number.isFinite(lat.minMs) || lat.minMs < 0)) {
        lat.minMs = null;
      }
      if (lat.maxMs !== null && (typeof lat.maxMs !== "number" || !Number.isFinite(lat.maxMs) || lat.maxMs < 0)) {
        lat.maxMs = null;
      }
      if (typeof lat.buckets !== "object" || lat.buckets === null) {
        lat.buckets = createInitialLatencyStats().buckets;
      } else {
        const b = lat.buckets as Record<string, unknown>;
        for (const k of ["le100ms", "le500ms", "le1000ms", "le3000ms", "le10000ms", "gt10000ms"]) {
          if (typeof b[k] !== "number" || !Number.isFinite(b[k]) || (b[k] as number) < 0) {
            b[k] = 0;
          }
        }
      }
    }
  }

  if (typeof rec.queue !== "object" || rec.queue === null) {
    rec.queue = createInitialQueueCounters();
  } else {
    const q = rec.queue as Record<string, unknown>;
    for (const field of QUEUE_NUMERIC_FIELDS) {
      if (typeof q[field] !== "number" || !Number.isFinite(q[field]) || (q[field] as number) < 0) {
        q[field] = 0;
      }
    }
  }

  if (!isDiagnosticBufferLike(rec.events)) {
    rec.events = new BoundedDiagnosticEventBuffer(DIAGNOSTIC_EVENT_BUFFER_CAPACITY);
  }
  rec.schemaVersion = GEMINI_TELEMETRY_SCHEMA_VERSION;
  return rec as unknown as KotobaQrl4ObservabilityState;
}

function getObservabilityState(state: KotobaGeminiRuntimeState): KotobaQrl4ObservabilityState {
  if (!state.observability || !isQrl4ObservabilityStateLike(state.observability)) {
    state.observability = ensureQrl4ObservabilityInPlace(state.observability);
  }
  return state.observability;
}

function recordDiagnosticEventInternal(
  state: KotobaGeminiRuntimeState,
  event: DiagnosticEventInput
): void {
  try {
    getObservabilityState(state).events.push(event);
  } catch {
    // Diagnostic recording must never interfere with request execution.
  }
}

function recordLatencySample(obs: KotobaQrl4ObservabilityState, durationMs: number): void {
  const safeMs =
    typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0
      ? Math.round(durationMs)
      : 0;
  const lat = obs.lifecycle.latency;
  lat.count += 1;
  lat.totalMs += safeMs;
  if (lat.minMs === null || safeMs < lat.minMs) {
    lat.minMs = safeMs;
  }
  if (lat.maxMs === null || safeMs > lat.maxMs) {
    lat.maxMs = safeMs;
  }
  if (safeMs <= 100) lat.buckets.le100ms += 1;
  else if (safeMs <= 500) lat.buckets.le500ms += 1;
  else if (safeMs <= 1000) lat.buckets.le1000ms += 1;
  else if (safeMs <= 3000) lat.buckets.le3000ms += 1;
  else if (safeMs <= 10000) lat.buckets.le10000ms += 1;
  else lat.buckets.gt10000ms += 1;
}

/**
 * Non-blocking route-level helper for recording HTTP 400 validation rejections
 * without counting them as valid logical Gemini requests or upstream dispatches.
 */
export function recordRequestValidationFailure(
  task: GeminiTaskKind,
  statusCode = 400,
  reason = "validation_error"
): void {
  try {
    const state = getRuntimeState();
    const obs = getObservabilityState(state);
    obs.lifecycle.validationFailed += 1;
    recordDiagnosticEventInternal(state, {
      eventType: "VALIDATION_FAILED",
      requestType: task,
      outcome: "failure",
      durationMs: 0,
      attempt: null,
      errorCategory: "INVALID_REQUEST",
      statusCode,
      reason,
    });
  } catch {
    // Telemetry must never fail request handling.
  }
}

/**
 * Safe helper to push a sanitized diagnostic event into the active runtime buffer.
 */
export function recordDiagnosticEventSafe(event: DiagnosticEventInput | Record<string, unknown>): boolean {
  try {
    const state = getRuntimeState();
    return getObservabilityState(state).events.push(event);
  } catch {
    return false;
  }
}

function createInitialTelemetry(): GeminiTelemetrySnapshot {
  return {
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
}

class BoundedLruCache<T> implements CacheStore<T> {
  private readonly store = new Map<string, { value: T; expiresAt: number }>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private expiredEvictions = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number
  ) {}

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.expiredEvictions += 1;
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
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
          this.evictions += 1;
        }
      }
    }
    this.store.set(key, { value, expiresAt: now + this.ttlMs });
  }

  peekStats(now = Date.now()): ReadOnlyCacheStats {
    let entries = 0;
    this.store.forEach((entry) => {
      if (now <= entry.expiresAt) {
        entries += 1;
      }
    });
    const lookups = this.hits + this.misses;
    return {
      entries,
      maxEntries: this.maxEntries,
      ttlMs: this.ttlMs,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      expiredEvictions: this.expiredEvictions,
      hitRate: lookups > 0 ? Math.round((this.hits / lookups) * 10000) / 10000 : 0,
    };
  }

  private pruneExpired(now: number): void {
    this.store.forEach((entry, k) => {
      if (now > entry.expiresAt) {
        this.store.delete(k);
        this.expiredEvictions += 1;
      }
    });
  }
}

function isCacheStoreLike<T>(value: unknown): value is CacheStore<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as CacheStore<T>).get === "function" &&
    typeof (value as CacheStore<T>).set === "function"
  );
}

function isStatusCacheEntryLike(value: unknown): value is StatusCacheEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as StatusCacheEntry).keyFingerprint === "string" &&
    typeof (value as StatusCacheEntry).model === "string" &&
    typeof (value as StatusCacheEntry).expiresAt === "number" &&
    Number.isFinite((value as StatusCacheEntry).expiresAt)
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function ensureTelemetryShapeInPlace(candidate: unknown): GeminiTelemetrySnapshot {
  if (typeof candidate !== "object" || candidate === null) {
    return createInitialTelemetry();
  }
  const t = candidate as Record<string, unknown>;
  const numericFields: Array<Exclude<keyof GeminiTelemetrySnapshot, "tasks">> = [
    "totalRequests",
    "geminiCalls",
    "cacheHits",
    "inFlightDedupHits",
    "retries",
    "rateLimitErrors",
    "abortedRequests",
    "activeConcurrency",
    "queuedRequests",
    "promptTokens",
    "candidateTokens",
    "totalTokens",
  ];
  for (const field of numericFields) {
    if (typeof t[field] !== "number" || !Number.isFinite(t[field])) {
      t[field] = 0;
    }
  }
  if (typeof t.tasks !== "object" || t.tasks === null) {
    t.tasks = {
      translation: 0,
      vocabulary: 0,
      ocr: 0,
      status: 0,
    };
  } else {
    const tasks = t.tasks as Record<string, unknown>;
    const taskKeys: GeminiTaskKind[] = ["translation", "vocabulary", "ocr", "status"];
    for (const key of taskKeys) {
      if (typeof tasks[key] !== "number" || !Number.isFinite(tasks[key])) {
        tasks[key] = 0;
      }
    }
  }
  return t as unknown as GeminiTelemetrySnapshot;
}

function createFreshRuntimeState(): KotobaGeminiRuntimeState {
  return {
    version: GEMINI_RUNTIME_STATE_VERSION,
    activeConcurrency: 0,
    waitQueue: [],
    inFlightRequests: new Map<string, InFlightEntry<unknown>>(),
    translationCache: new BoundedLruCache<ModelTranslationOutput>(200, 60 * 60 * 1000),
    vocabularyCache: new BoundedLruCache<TranslationResult>(200, 60 * 60 * 1000),
    ocrCache: new BoundedLruCache<string>(50, 30 * 60 * 1000),
    statusCache: null,
    rateLimiter: createInitialRateLimiterStore(),
    telemetry: createInitialTelemetry(),
    observability: createInitialQrl4Observability(),
  };
}

export function getRuntimeState(): KotobaGeminiRuntimeState {
  const existing = globalThis.__kotobaGeminiState as unknown;

  if (existing === undefined) {
    const fresh = createFreshRuntimeState();
    globalThis.__kotobaGeminiState = fresh;
    return fresh;
  }

  if (typeof existing !== "object" || existing === null) {
    throw new GeminiConfigError(
      "Incompatible global Gemini runtime state detected (non-object); refusing unsafe reset."
    );
  }

  const candidate = existing as Record<string, unknown>;
  const coreCompatible =
    isNonNegativeInteger(candidate.activeConcurrency) &&
    Array.isArray(candidate.waitQueue) &&
    candidate.inFlightRequests instanceof Map;

  if (!coreCompatible) {
    throw new GeminiConfigError(
      `Incompatible global Gemini runtime state (version=${String(
        candidate.version ?? "unknown"
      )}); cannot safely migrate active concurrency/queue structures.`
    );
  }

  if (
    candidate.version === GEMINI_RUNTIME_STATE_VERSION &&
    isCacheStoreLike<ModelTranslationOutput>(candidate.translationCache) &&
    isCacheStoreLike<TranslationResult>(candidate.vocabularyCache) &&
    isCacheStoreLike<string>(candidate.ocrCache) &&
    (candidate.statusCache === null || isStatusCacheEntryLike(candidate.statusCache)) &&
    isRateLimiterStoreQrl4Ready(candidate.rateLimiter) &&
    typeof candidate.telemetry === "object" &&
    candidate.telemetry !== null &&
    isQrl4ObservabilityStateLike(candidate.observability)
  ) {
    return candidate as unknown as KotobaGeminiRuntimeState;
  }

  // Safe in-place migration: preserve exact object identity for live activeConcurrency,
  // waitQueue, inFlightRequests, and any structurally compatible caches/rateLimiter/telemetry.
  if (!isCacheStoreLike<ModelTranslationOutput>(candidate.translationCache)) {
    candidate.translationCache = new BoundedLruCache<ModelTranslationOutput>(
      200,
      60 * 60 * 1000
    );
  }
  if (!isCacheStoreLike<TranslationResult>(candidate.vocabularyCache)) {
    candidate.vocabularyCache = new BoundedLruCache<TranslationResult>(200, 60 * 60 * 1000);
  }
  if (!isCacheStoreLike<string>(candidate.ocrCache)) {
    candidate.ocrCache = new BoundedLruCache<string>(50, 30 * 60 * 1000);
  }
  if (candidate.statusCache !== null && !isStatusCacheEntryLike(candidate.statusCache)) {
    candidate.statusCache = null;
  }
  candidate.rateLimiter = ensureRateLimiterStoreInPlace(candidate.rateLimiter);
  candidate.telemetry = ensureTelemetryShapeInPlace(candidate.telemetry);
  candidate.observability = ensureQrl4ObservabilityInPlace(candidate.observability);
  candidate.version = GEMINI_RUNTIME_STATE_VERSION;

  return candidate as unknown as KotobaGeminiRuntimeState;
}

export function recordUsageMetadata(usage?: UsageMetadata | null) {
  if (!usage) return;
  const { telemetry } = getRuntimeState();
  const prompt = Number(usage.promptTokenCount) || 0;
  const candidates = Number(usage.candidatesTokenCount) || 0;
  const thoughts = Number(usage.thoughtsTokenCount) || 0;
  const total = Number(usage.totalTokenCount) || prompt + candidates + thoughts;
  telemetry.promptTokens += prompt;
  telemetry.candidateTokens += candidates;
  telemetry.totalTokens += total;
}

export function recordStatusCheckTelemetry(options: {
  cached: boolean;
  usage?: UsageMetadata | null;
}) {
  const { telemetry } = getRuntimeState();
  telemetry.totalRequests += 1;
  telemetry.tasks.status += 1;
  if (options.cached) {
    telemetry.cacheHits += 1;
  } else {
    telemetry.geminiCalls += 1;
    recordUsageMetadata(options.usage);
  }
}

function readFiniteCounter(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function readOptionalFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function peekCacheStatsSafe(cache: unknown, nowMs: number): ReadOnlyCacheStats | null {
  if (
    typeof cache === "object" &&
    cache !== null &&
    typeof (cache as CacheStore<unknown>).peekStats === "function"
  ) {
    const stats = (cache as Required<CacheStore<unknown>>).peekStats(nowMs);
    const hits = readFiniteCounter(stats.hits);
    const misses = readFiniteCounter(stats.misses);
    const lookups = hits + misses;
    return {
      entries: readFiniteCounter(stats.entries),
      maxEntries: readFiniteCounter(stats.maxEntries),
      ttlMs: readFiniteCounter(stats.ttlMs),
      hits,
      misses,
      evictions: readFiniteCounter(stats.evictions),
      expiredEvictions: readFiniteCounter(stats.expiredEvictions),
      hitRate:
        typeof stats.hitRate === "number" && Number.isFinite(stats.hitRate) && stats.hitRate >= 0
          ? stats.hitRate
          : lookups > 0
            ? Math.round((hits / lookups) * 10000) / 10000
            : 0,
    };
  }
  return null;
}

function sampleRuntimeMemoryReadOnly(
  activeConcurrency: number,
  queueDepth: number,
  sampledAtIso: string
): ReadOnlyRuntimeMemorySnapshot {
  const note =
    "Read-time Node.js process.memoryUsage() estimate; does not reflect total OS RAM availability.";
  if (typeof process === "undefined" || process === null || typeof process.memoryUsage !== "function") {
    return {
      available: false,
      sampledAtIso,
      rssBytes: null,
      heapUsedBytes: null,
      heapTotalBytes: null,
      externalBytes: null,
      arrayBuffersBytes: null,
      uptimeSeconds: null,
      activeConcurrency,
      queueDepth,
      observationalNote: note,
    };
  }
  try {
    const mem = process.memoryUsage() as Partial<NodeJS.MemoryUsage> | null | undefined;
    const uptime =
      typeof process.uptime === "function" ? readOptionalFiniteNumber(process.uptime()) : null;
    return {
      available: typeof mem === "object" && mem !== null,
      sampledAtIso,
      rssBytes: readOptionalFiniteNumber(mem?.rss),
      heapUsedBytes: readOptionalFiniteNumber(mem?.heapUsed),
      heapTotalBytes: readOptionalFiniteNumber(mem?.heapTotal),
      externalBytes: readOptionalFiniteNumber(mem?.external),
      arrayBuffersBytes: readOptionalFiniteNumber(mem?.arrayBuffers),
      uptimeSeconds: uptime !== null ? Math.round(uptime * 100) / 100 : null,
      activeConcurrency,
      queueDepth,
      observationalNote: note,
    };
  } catch {
    return {
      available: false,
      sampledAtIso,
      rssBytes: null,
      heapUsedBytes: null,
      heapTotalBytes: null,
      externalBytes: null,
      arrayBuffersBytes: null,
      uptimeSeconds: null,
      activeConcurrency,
      queueDepth,
      observationalNote: note,
    };
  }
}

function buildReadOnlyRequestLifecycle(
  obs: KotobaQrl4ObservabilityState | null,
  tokenReconciliationCount: number
): ReadOnlyRequestLifecycleTelemetry {
  const lc = obs?.lifecycle;
  const lat = lc?.latency;
  const count = readFiniteCounter(lat?.count);
  const totalMs = readFiniteCounter(lat?.totalMs);
  return {
    available: true,
    requestsReceived: readFiniteCounter(lc?.requestsReceived),
    validationFailed: readFiniteCounter(lc?.validationFailed),
    cacheChecked: readFiniteCounter(lc?.cacheChecked),
    cacheHits: readFiniteCounter(lc?.cacheHits),
    cacheMisses: readFiniteCounter(lc?.cacheMisses),
    dedupChecked: readFiniteCounter(lc?.dedupChecked),
    dedupSubscribersJoined: readFiniteCounter(lc?.dedupSubscribersJoined),
    queueEnqueued: readFiniteCounter(lc?.queueEnqueued),
    concurrencyAdmissions: readFiniteCounter(lc?.concurrencyAdmissions),
    rateBudgetReservations: readFiniteCounter(lc?.rateBudgetReservations),
    geminiDispatches: readFiniteCounter(lc?.geminiDispatches),
    initialDispatches: readFiniteCounter(lc?.initialDispatches),
    retryDispatches: readFiniteCounter(lc?.retryDispatches),
    responsesReceived: readFiniteCounter(lc?.responsesReceived),
    tokenReconciliations: readFiniteCounter(tokenReconciliationCount),
    completed: readFiniteCounter(lc?.completed),
    completedFromCache: readFiniteCounter(lc?.completedFromCache),
    completedFromDedup: readFiniteCounter(lc?.completedFromDedup),
    completedFromUpstream: readFiniteCounter(lc?.completedFromUpstream),
    failed: readFiniteCounter(lc?.failed),
    queueOverflow: readFiniteCounter(lc?.queueOverflow),
    queueTimeout: readFiniteCounter(lc?.queueTimeout),
    rateLimitRejected: readFiniteCounter(lc?.rateLimitRejected),
    cooldownRejected: readFiniteCounter(lc?.cooldownRejected),
    requestTimeout: readFiniteCounter(lc?.requestTimeout),
    providerError: readFiniteCounter(lc?.providerError),
    otherFailed: readFiniteCounter(lc?.otherFailed),
    aborted: readFiniteCounter(lc?.aborted),
    abortedPreDispatch: readFiniteCounter(lc?.abortedPreDispatch),
    abortedPostDispatch: readFiniteCounter(lc?.abortedPostDispatch),
    latency: {
      count,
      totalMs,
      minMs: readOptionalFiniteNumber(lat?.minMs),
      maxMs: readOptionalFiniteNumber(lat?.maxMs),
      averageMs: count > 0 ? Math.round((totalMs / count) * 100) / 100 : 0,
      buckets: {
        le100ms: readFiniteCounter(lat?.buckets?.le100ms),
        le500ms: readFiniteCounter(lat?.buckets?.le500ms),
        le1000ms: readFiniteCounter(lat?.buckets?.le1000ms),
        le3000ms: readFiniteCounter(lat?.buckets?.le3000ms),
        le10000ms: readFiniteCounter(lat?.buckets?.le10000ms),
        gt10000ms: readFiniteCounter(lat?.buckets?.gt10000ms),
      },
    },
  };
}

function buildReadOnlyQueueDiagnostics(
  state: KotobaGeminiRuntimeState | null,
  obs: KotobaQrl4ObservabilityState | null
): ReadOnlyQueueDiagnostics {
  const q = obs?.queue;
  const activeConcurrency = state ? readFiniteCounter(state.activeConcurrency) : 0;
  const queueCurrentDepth = state ? readFiniteCounter(state.waitQueue.length) : 0;
  const samples = readFiniteCounter(q?.queueWaitSamples);
  const waitTotalMs = readFiniteCounter(q?.queueWaitTotalMs);
  return {
    queueCurrentDepth,
    queueMaxDepth: Math.max(queueCurrentDepth, readFiniteCounter(q?.queueMaxDepth)),
    queueTotalEnqueued: readFiniteCounter(q?.queueTotalEnqueued),
    queueTotalCompleted: readFiniteCounter(q?.queueTotalCompleted),
    queueTimeoutErrors: readFiniteCounter(q?.queueTimeoutErrors),
    queueOverflowErrors: readFiniteCounter(q?.queueOverflowErrors),
    queueCancelled: readFiniteCounter(q?.queueCancelled),
    queueWaitTotalMs: waitTotalMs,
    queueWaitMaxMs: readFiniteCounter(q?.queueWaitMaxMs),
    queueWaitAverageMs: samples > 0 ? Math.round((waitTotalMs / samples) * 100) / 100 : 0,
    activeConcurrency,
    maxConcurrencyObserved: Math.max(activeConcurrency, readFiniteCounter(q?.maxConcurrencyObserved)),
  };
}

function buildReadOnlyCacheDiagnostics(params: {
  translation: ReadOnlyCacheStats | null;
  vocabulary: ReadOnlyCacheStats | null;
  ocr: ReadOnlyCacheStats | null;
  statusCacheActive: boolean;
  statusCacheRemainingMs: number;
}): ReadOnlyCacheDiagnostics {
  const list = [params.translation, params.vocabulary, params.ocr].filter(
    (item): item is ReadOnlyCacheStats => item !== null
  );
  let totalEntries = 0;
  let totalHits = 0;
  let totalMisses = 0;
  let totalEvictions = 0;
  let totalExpiredEvictions = 0;
  for (const c of list) {
    totalEntries += c.entries;
    totalHits += c.hits;
    totalMisses += c.misses;
    totalEvictions += c.evictions;
    totalExpiredEvictions += c.expiredEvictions;
  }
  const lookups = totalHits + totalMisses;
  return {
    totalEntries,
    totalHits,
    totalMisses,
    totalEvictions,
    totalExpiredEvictions,
    hitRate: lookups > 0 ? Math.round((totalHits / lookups) * 10000) / 10000 : 0,
    caches: {
      translation: params.translation ? { ...params.translation } : null,
      vocabulary: params.vocabulary ? { ...params.vocabulary } : null,
      ocr: params.ocr ? { ...params.ocr } : null,
      statusCacheActive: params.statusCacheActive,
      statusCacheRemainingMs: params.statusCacheRemainingMs,
    },
  };
}

function buildReadOnlyDiagnosticEvents(
  obs: KotobaQrl4ObservabilityState | null
): ReadOnlyDiagnosticEventsSnapshot {
  if (obs && isDiagnosticBufferLike(obs.events)) {
    try {
      return obs.events.snapshot();
    } catch {
      // fall through to clean empty snapshot
    }
  }
  return {
    capacity: DIAGNOSTIC_EVENT_BUFFER_CAPACITY,
    count: 0,
    totalRecorded: 0,
    totalDropped: 0,
    events: [],
  };
}

/**
 * Strictly read-only, non-mutating, detached telemetry snapshot of the Gemini runtime.
 *
 * Guarantees:
 * - Never initializes or mutates globalThis.__kotobaGeminiState.
 * - Never prunes partitions, modifies counters, releases reservations, or touches cache LRU order.
 * - Never dispatches Gemini requests or exposes API keys, fingerprints, prompts, or user content.
 * - Returns fresh detached plain objects containing only allowlisted metadata primitives.
 */
export function getReadOnlyGeminiTelemetry(options?: {
  modelName?: string;
}): ReadOnlyGeminiTelemetrySnapshot {
  const effectiveModel = options?.modelName || GEMINI_MODEL;
  const apiKeyFingerprint = getApiKeyFingerprint();
  const rawGlobal = globalThis.__kotobaGeminiState as unknown;

  const isValidState =
    typeof rawGlobal === "object" &&
    rawGlobal !== null &&
    isNonNegativeInteger((rawGlobal as Record<string, unknown>).activeConcurrency) &&
    Array.isArray((rawGlobal as Record<string, unknown>).waitQueue) &&
    (rawGlobal as Record<string, unknown>).inFlightRequests instanceof Map;

  const state = isValidState ? (rawGlobal as KotobaGeminiRuntimeState) : null;
  const rateLimiterStore =
    state && isRateLimiterStoreLike(state.rateLimiter) ? state.rateLimiter : null;
  const obs =
    state && typeof state.observability === "object" && state.observability !== null
      ? state.observability
      : null;

  const wallClockMs =
    rateLimiterStore && typeof rateLimiterStore.getWallClockMs === "function"
      ? rateLimiterStore.getWallClockMs()
      : Date.now();
  const safeWallClockMs = Number.isFinite(wallClockMs) ? wallClockMs : Date.now();

  const rlDiag: ReadOnlyRateLimiterDiagnostics = peekRateLimiterDiagnostics(
    rateLimiterStore,
    apiKeyFingerprint,
    effectiveModel
  );

  const rawTel =
    state && typeof state.telemetry === "object" && state.telemetry !== null
      ? (state.telemetry as unknown as Record<string, unknown>)
      : null;
  const rawTasks =
    rawTel && typeof rawTel.tasks === "object" && rawTel.tasks !== null
      ? (rawTel.tasks as Record<string, unknown>)
      : null;

  const statusEntry =
    state && isStatusCacheEntryLike(state.statusCache) ? state.statusCache : null;
  const statusCacheActive = Boolean(
    statusEntry &&
      statusEntry.keyFingerprint === apiKeyFingerprint &&
      statusEntry.model === effectiveModel &&
      safeWallClockMs <= statusEntry.expiresAt
  );
  const statusCacheRemainingMs =
    statusCacheActive && statusEntry
      ? Math.max(0, Math.ceil(statusEntry.expiresAt - safeWallClockMs))
      : 0;

  const translationCacheStats = state ? peekCacheStatsSafe(state.translationCache, safeWallClockMs) : null;
  const vocabularyCacheStats = state ? peekCacheStatsSafe(state.vocabularyCache, safeWallClockMs) : null;
  const ocrCacheStats = state ? peekCacheStatsSafe(state.ocrCache, safeWallClockMs) : null;

  const activeConcurrency = state ? state.activeConcurrency : 0;
  const queuedRequests = state ? state.waitQueue.length : 0;

  const cacheDiagnostics = buildReadOnlyCacheDiagnostics({
    translation: translationCacheStats,
    vocabulary: vocabularyCacheStats,
    ocr: ocrCacheStats,
    statusCacheActive,
    statusCacheRemainingMs,
  });

  return {
    capturedAtIso: rlDiag.capturedAtIso,
    telemetryVersion: GEMINI_TELEMETRY_SCHEMA_VERSION,
    initialized: state !== null,
    runtime: {
      version: state && typeof state.version === "string" ? state.version : null,
      expectedVersion: GEMINI_RUNTIME_STATE_VERSION,
      model: effectiveModel,
      activeConcurrency,
      maxConcurrency: MAX_CONCURRENT_REQUESTS,
      queuedRequests,
      maxQueueSize: MAX_QUEUE_SIZE,
      inFlightRequests: state ? state.inFlightRequests.size : 0,
    },
    rateLimit: {
      configValid: rlDiag.configValid,
      processLocalOnly: true,
      currentModel: rlDiag.currentModel,
      partitionScope: rlDiag.partitionScope,
      partitionCount: rlDiag.partitionCount,
      rpdWindowMode: rlDiag.rpdWindowMode,
      rpm: {
        configured: rlDiag.rpmConfigured,
        limit: rlDiag.rpmLimit,
        current: rlDiag.currentRpm,
        remaining: rlDiag.rpmRemaining,
        waits: rlDiag.rpmWaits,
        waitTotalMs: rlDiag.rpmWaitTotalMs,
        rejections: rlDiag.rpmRejections,
      },
      tpm: {
        configured: rlDiag.tpmConfigured,
        limit: rlDiag.tpmLimit,
        current: rlDiag.currentTpm,
        remaining: rlDiag.tpmRemaining,
        waits: rlDiag.tpmWaits,
        waitTotalMs: rlDiag.tpmWaitTotalMs,
        rejections: rlDiag.tpmRejections,
        reconciliationCount: rlDiag.tokenReconciliation.reconciliationCount,
      },
      rpd: {
        configured: rlDiag.rpdConfigured,
        limit: rlDiag.rpdLimit,
        current: rlDiag.dailyRequests,
        remaining: rlDiag.rpdRemaining,
        currentDayKey: rlDiag.currentRpdDayKey,
        msUntilReset: rlDiag.msUntilRpdReset,
        rejections: rlDiag.rpdRejections,
      },
      cooldown: {
        active: rlDiag.cooldownActive,
        remainingMs: rlDiag.cooldownRemainingMs,
        expiresAtIso: rlDiag.cooldownExpiresAtIso,
        consecutiveTransient429s: rlDiag.consecutiveTransient429s,
        activations: rlDiag.cooldownActivations,
        extensions: rlDiag.cooldownExtensions,
        rejections: rlDiag.cooldownRejections,
        waits: rlDiag.cooldownWaits,
        waitTotalMs: rlDiag.cooldownWaitTotalMs,
      },
      rateLimitWaits: rlDiag.rateLimitWaits,
      localRateLimitRejections: rlDiag.localRateLimitRejections,
      partitions: rlDiag.partitions.map((p) => ({ ...p })),
    },
    tokens: {
      activeTokenReservations: rlDiag.activeTokenReservations,
      outstandingReservationCount: rlDiag.outstandingReservationCount,
      estimatedInputTokens: rlDiag.estimatedInputTokens,
      actualInputTokens: rlDiag.actualInputTokens,
      promptTokens: readFiniteCounter(rawTel?.promptTokens),
      candidateTokens: readFiniteCounter(rawTel?.candidateTokens),
      totalTokens: readFiniteCounter(rawTel?.totalTokens),
    },
    tokenReconciliation: { ...rlDiag.tokenReconciliation },
    retryAndCooldown: {
      maxRetriesConfigured: rlDiag.maxRetriesConfigured,
      configuredMaxRetries: rlDiag.configuredMaxRetries,
      effectiveMaxRetries: rlDiag.effectiveMaxRetries,
      statusMaxRetries: 0,
      retries: readFiniteCounter(rawTel?.retries),
      rateLimitErrors: readFiniteCounter(rawTel?.rateLimitErrors),
      consecutiveTransient429s: rlDiag.consecutiveTransient429s,
      cooldownActive: rlDiag.cooldownActive,
      cooldownRemainingMs: rlDiag.cooldownRemainingMs,
      cooldownExpiresAtIso: rlDiag.cooldownExpiresAtIso,
    },
    requests: {
      totalRequests: readFiniteCounter(rawTel?.totalRequests),
      geminiCalls: readFiniteCounter(rawTel?.geminiCalls),
      cacheHits: readFiniteCounter(rawTel?.cacheHits),
      inFlightDedupHits: readFiniteCounter(rawTel?.inFlightDedupHits),
      abortedRequests: readFiniteCounter(rawTel?.abortedRequests),
      tasks: {
        translation: readFiniteCounter(rawTasks?.translation),
        vocabulary: readFiniteCounter(rawTasks?.vocabulary),
        ocr: readFiniteCounter(rawTasks?.ocr),
        status: readFiniteCounter(rawTasks?.status),
      },
      outcomeCountersAvailable: false,
    },
    requestLifecycle: buildReadOnlyRequestLifecycle(
      obs,
      rlDiag.tokenReconciliation.reconciliationCount
    ),
    queueDiagnostics: buildReadOnlyQueueDiagnostics(state, obs),
    caches: {
      translation: translationCacheStats ? { ...translationCacheStats } : null,
      vocabulary: vocabularyCacheStats ? { ...vocabularyCacheStats } : null,
      ocr: ocrCacheStats ? { ...ocrCacheStats } : null,
      statusCacheActive,
      statusCacheRemainingMs,
    },
    cacheDiagnostics,
    runtimeMemory: sampleRuntimeMemoryReadOnly(
      activeConcurrency,
      queuedRequests,
      rlDiag.capturedAtIso
    ),
    diagnosticEvents: buildReadOnlyDiagnosticEvents(obs),
  };
}

export function getGeminiTelemetry(modelName = GEMINI_MODEL): GeminiTelemetrySnapshot {
  const state = getRuntimeState();
  const readOnly = getReadOnlyGeminiTelemetry({ modelName });
  return {
    ...state.telemetry,
    activeConcurrency: state.activeConcurrency,
    queuedRequests: state.waitQueue.length,
    tasks: { ...state.telemetry.tasks },
    rateLimiter: getRateLimiterTelemetrySnapshot(
      state.rateLimiter,
      getApiKeyFingerprint(),
      modelName
    ),
    telemetryVersion: GEMINI_TELEMETRY_SCHEMA_VERSION,
    requestLifecycle: readOnly.requestLifecycle,
    queueDiagnostics: readOnly.queueDiagnostics,
    tokenReconciliation: readOnly.tokenReconciliation,
    cacheDiagnostics: readOnly.cacheDiagnostics,
    runtimeMemory: readOnly.runtimeMemory,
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

function tryParseApiErrorJson(err: unknown): Record<string, unknown> | null {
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

function retryMsToSeconds(ms: number | undefined): number | undefined {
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

function toSanitizedGeminiError(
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

function computeRetryDelayMs(attempt: number, providerRetryAfterMs?: number): number {
  if (providerRetryAfterMs !== undefined) {
    return Math.min(MAX_BACKOFF_MS, Math.max(0, providerRetryAfterMs));
  }
  const exponentialWithJitter =
    RETRY_BASE_DELAY_MS * Math.pow(2, attempt) +
    Math.floor(Math.random() * RETRY_JITTER_MS);
  return Math.min(MAX_BACKOFF_MS, exponentialWithJitter);
}

// -------------------------------------------------------------
// Bounded Concurrency Queue
// -------------------------------------------------------------

function createIdempotentRelease(): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseSlot();
  };
}

function recordConcurrencyAdmission(state: KotobaGeminiRuntimeState): void {
  const obs = getObservabilityState(state);
  obs.lifecycle.concurrencyAdmissions += 1;
  if (state.activeConcurrency > obs.queue.maxConcurrencyObserved) {
    obs.queue.maxConcurrencyObserved = state.activeConcurrency;
  }
}

function drainWaitQueue() {
  const state = getRuntimeState();
  while (state.waitQueue.length > 0 && state.activeConcurrency < MAX_CONCURRENT_REQUESTS) {
    const next = state.waitQueue.shift();
    if (!next) break;
    if (typeof next.grant === "function") {
      next.grant();
    } else if (typeof next.resolve === "function") {
      // Back-compat path for a live waiter enqueued before an in-place HMR migration.
      next.cleanup?.();
      state.activeConcurrency += 1;
      recordConcurrencyAdmission(state);
      next.resolve(createIdempotentRelease());
    }
  }
}

function releaseSlot() {
  const state = getRuntimeState();
  state.activeConcurrency = Math.max(0, state.activeConcurrency - 1);
  drainWaitQueue();
}

type QueuedSlotGrantOutcome =
  | { granted: true; release: () => void; reservation: RateLimitReservationHandle }
  | { granted: false; blocked: Extract<RateLimitReserveResult, { allowed: false }> };

function enqueueRateAwareConcurrencyWaiter(params: {
  task: GeminiTaskKind;
  signal?: AbortSignal;
  queueWaitMs?: number;
  tryReserve: () => RateLimitReserveResult;
}): Promise<QueuedSlotGrantOutcome> {
  const { task, signal, queueWaitMs = MAX_QUEUE_WAIT_MS, tryReserve } = params;
  const state = getRuntimeState();
  const obs = getObservabilityState(state);

  if (signal?.aborted) {
    return Promise.reject(new GeminiAbortError());
  }

  // Drain any stranded FIFO waiters before checking fast-path availability.
  if (state.waitQueue.length > 0 && state.activeConcurrency < MAX_CONCURRENT_REQUESTS) {
    drainWaitQueue();
  }

  if (state.activeConcurrency < MAX_CONCURRENT_REQUESTS && state.waitQueue.length === 0) {
    const reserved = tryReserve();
    if (reserved.allowed) {
      obs.lifecycle.rateBudgetReservations += 1;
      state.activeConcurrency += 1;
      recordConcurrencyAdmission(state);
      return Promise.resolve({
        granted: true,
        release: createIdempotentRelease(),
        reservation: reserved.reservation,
      });
    }
    return Promise.resolve({ granted: false, blocked: reserved });
  }

  if (state.waitQueue.length >= MAX_QUEUE_SIZE) {
    obs.queue.queueOverflowErrors += 1;
    recordDiagnosticEventInternal(state, {
      eventType: "QUEUE_OVERFLOW",
      requestType: task,
      outcome: "failure",
      durationMs: 0,
      attempt: null,
      errorCategory: "QUEUE_OVERLOADED",
      statusCode: 429,
      reason: "queue_overflow",
    });
    return Promise.reject(new GeminiQueueOverflowError());
  }

  return new Promise<QueuedSlotGrantOutcome>((resolve, reject) => {
    let settled = false;
    let waitDurationRecorded = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enqueuedAtMs = performance.now();

    const recordWaitDuration = (): number => {
      const waitMs = Math.max(0, Math.round(performance.now() - enqueuedAtMs));
      if (!waitDurationRecorded) {
        waitDurationRecorded = true;
        obs.queue.queueWaitSamples += 1;
        obs.queue.queueWaitTotalMs += waitMs;
        if (waitMs > obs.queue.queueWaitMaxMs) {
          obs.queue.queueWaitMaxMs = waitMs;
        }
      }
      return waitMs;
    };

    const removeFromQueue = () => {
      const idx = state.waitQueue.indexOf(waiter);
      if (idx !== -1) {
        state.waitQueue.splice(idx, 1);
      }
    };

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      removeFromQueue();
      cleanup();
      recordWaitDuration();
      obs.queue.queueCancelled += 1;
      reject(new GeminiAbortError());
    };

    const onTimeout = () => {
      if (settled) return;
      settled = true;
      removeFromQueue();
      cleanup();
      const waitedMs = recordWaitDuration();
      obs.queue.queueTimeoutErrors += 1;
      recordDiagnosticEventInternal(state, {
        eventType: "QUEUE_TIMEOUT",
        requestType: task,
        outcome: "failure",
        durationMs: waitedMs,
        attempt: null,
        errorCategory: "QUEUE_TIMEOUT",
        statusCode: 504,
        reason: "queue_timeout",
      });
      reject(new GeminiQueueTimeoutError());
    };

    const waiter: QueuedWaiter = {
      grant: () => {
        if (settled) {
          cleanup();
          return false;
        }
        if (signal?.aborted) {
          settled = true;
          cleanup();
          recordWaitDuration();
          obs.queue.queueCancelled += 1;
          reject(new GeminiAbortError());
          return false;
        }
        // Synchronously commit rate budget + concurrency slot in the SAME tick inside releaseSlot()
        // so no late-arriving fast-path caller can steal capacity ahead of this FIFO waiter.
        let reserved: RateLimitReserveResult;
        try {
          reserved = tryReserve();
        } catch (err) {
          settled = true;
          cleanup();
          recordWaitDuration();
          reject(err);
          return false;
        }
        if (!reserved.allowed) {
          settled = true;
          cleanup();
          recordWaitDuration();
          // Do NOT hold a concurrency slot when blocked by quota/cooldown; return false so
          // drainWaitQueue() can immediately serve the next waiter in FIFO order.
          resolve({ granted: false, blocked: reserved });
          return false;
        }
        settled = true;
        cleanup();
        recordWaitDuration();
        obs.queue.queueTotalCompleted += 1;
        obs.lifecycle.rateBudgetReservations += 1;
        state.activeConcurrency += 1;
        recordConcurrencyAdmission(state);
        resolve({
          granted: true,
          release: createIdempotentRelease(),
          reservation: reserved.reservation,
        });
        return true;
      },
      cleanup,
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    if (Number.isFinite(queueWaitMs) && queueWaitMs >= 0) {
      timer = setTimeout(onTimeout, queueWaitMs);
    }
    state.waitQueue.push(waiter);
    obs.lifecycle.queueEnqueued += 1;
    obs.queue.queueTotalEnqueued += 1;
    if (state.waitQueue.length > obs.queue.queueMaxDepth) {
      obs.queue.queueMaxDepth = state.waitQueue.length;
    }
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

function readValidatedQuotaConfig(): QuotaConfig {
  try {
    return readQuotaConfig();
  } catch (err) {
    if (err instanceof InvalidQuotaConfigError) {
      throw new GeminiConfigError(err.message);
    }
    throw err;
  }
}

function createLocalRateLimitError(params: {
  reason: LocalRateLimitReason;
  waitMs: number;
  exceedsWindowCapacity?: boolean;
}): GeminiLocalRateLimitError {
  const { reason, waitMs, exceedsWindowCapacity } = params;
  const retryAfterMs = exceedsWindowCapacity ? undefined : Math.max(1, Math.ceil(waitMs));
  const retryAfterSeconds = retryMsToSeconds(retryAfterMs);

  let category: GeminiErrorCategory;
  let code: string;
  let userMessage: string;

  if (reason === "RPD") {
    category = "QUOTA_EXHAUSTED_DAILY";
    code = "QUOTA_EXHAUSTED";
    userMessage =
      "ใช้งานครบโควตาคำขอรายวันที่กำหนดไว้ในเครื่องแล้ว (RPD) กรุณารอสักครู่หรือตรวจสอบค่า GEMINI_MAX_RPD";
  } else if (reason === "COOLDOWN") {
    category = "RATE_LIMIT_TRANSIENT";
    code = "RATE_LIMITED";
    userMessage =
      "ระบบกำลังพักการส่งคำขอชั่วคราวตามช่วง Cooldown ของ Gemini API กรุณารอสักครู่แล้วลองใหม่อีกครั้ง";
  } else if (reason === "TPM") {
    category = "RATE_LIMIT_TRANSIENT";
    code = "RATE_LIMITED";
    userMessage = exceedsWindowCapacity
      ? "ปริมาณโทเค็นของข้อความนี้เกินขีดจำกัด TPM ที่ตั้งไว้ในระบบ (GEMINI_MAX_TPM)"
      : "โควตาโทเค็นต่อนาทีที่กำหนดไว้ในระบบเต็มชั่วคราว (TPM) กรุณารอสักครู่แล้วลองใหม่อีกครั้ง";
  } else {
    category = "RATE_LIMIT_TRANSIENT";
    code = "RATE_LIMITED";
    userMessage =
      "ส่งคำขอครบจำนวนต่อนาทีที่กำหนดไว้ในระบบแล้ว (RPM) กรุณารอสักครู่แล้วลองใหม่อีกครั้ง";
  }

  const classification: GeminiErrorClassification = {
    category,
    retryable: reason !== "RPD" && !exceedsWindowCapacity,
    httpStatus: 429,
    code,
    userMessage,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };

  return new GeminiLocalRateLimitError(reason, userMessage, classification);
}

function extractUsageMetadataFromError(err: unknown): UsageMetadata | null {
  if (typeof err !== "object" || err === null) return null;
  const resp = (err as { response?: unknown }).response;
  if (typeof resp !== "object" || resp === null) return null;
  const usage = (resp as { usageMetadata?: unknown }).usageMetadata;
  if (typeof usage !== "object" || usage === null) return null;
  return usage as UsageMetadata;
}

const RATE_WAIT_TIMER_JITTER_SLACK_MS = 10;
const MAX_RATE_WAIT_ITERATIONS = 10;

/**
 * Coordinates rate-limit / cooldown waiting OUTSIDE active concurrency slots, then
 * atomically acquires a FIFO concurrency slot + RPM/TPM/RPD reservation with zero TOCTOU gap.
 */
async function acquireRateBudgetAndSlot(params: {
  task: GeminiTaskKind;
  attempt: number;
  signal: AbortSignal;
  partitionKey: string;
  config: QuotaConfig;
  estimatedInputTokens: number;
  queueWaitMs: number;
  maxRateWaitMs: number;
}): Promise<{ release: () => void; reservation: RateLimitReservationHandle }> {
  const { task, attempt, signal, partitionKey, config, estimatedInputTokens, queueWaitMs, maxRateWaitMs } =
    params;
  const state = getRuntimeState();
  const safeMaxWaitMs = Math.max(0, maxRateWaitMs);
  const rateWaitStartMs = state.rateLimiter.getNowMs();
  let totalSleptMs = 0;
  let waitIterations = 0;
  let countedWait = false;

  const canWaitFor = (blocked: Extract<RateLimitReserveResult, { allowed: false }>): boolean => {
    if (blocked.reason === "RPD" || blocked.exceedsWindowCapacity) {
      return false;
    }
    if (waitIterations >= MAX_RATE_WAIT_ITERATIONS) {
      return false;
    }
    const elapsedWaitMs = Math.max(0, state.rateLimiter.getNowMs() - rateWaitStartMs);
    // Strict budget on first wait; allow tiny timer-jitter top-up after an already-completed sleep.
    const jitterSlack =
      waitIterations > 0 && blocked.waitMs <= RATE_WAIT_TIMER_JITTER_SLACK_MS
        ? RATE_WAIT_TIMER_JITTER_SLACK_MS
        : 0;
    const budgetCeiling = safeMaxWaitMs + jitterSlack;
    return elapsedWaitMs + blocked.waitMs <= budgetCeiling && totalSleptMs + blocked.waitMs <= budgetCeiling;
  };

  const handleBlockedRateCheck = async (
    blocked: Extract<RateLimitReserveResult, { allowed: false }>
  ): Promise<void> => {
    if (!canWaitFor(blocked)) {
      recordLocalRateLimitRejection(state.rateLimiter, partitionKey, blocked.reason);
      recordDiagnosticEventInternal(state, {
        eventType: blocked.reason === "COOLDOWN" ? "COOLDOWN_REJECTED" : "RATE_LIMIT_REJECTED",
        requestType: task,
        outcome: "throttled",
        durationMs: null,
        attempt,
        errorCategory:
          blocked.reason === "RPD" ? "QUOTA_EXHAUSTED_DAILY" : "RATE_LIMIT_TRANSIENT",
        statusCode: 429,
        reason: blocked.exceedsWindowCapacity ? "exceeds_window" : blocked.reason,
      });
      throw createLocalRateLimitError(blocked);
    }

    const isNewLogicalWait = !countedWait;
    countedWait = true;
    waitIterations += 1;
    totalSleptMs += blocked.waitMs;
    const sleepStartMono = performance.now();
    try {
      await sleepWithSignal(blocked.waitMs, signal);
    } finally {
      const actualWaitMs = Math.max(0, Math.round(performance.now() - sleepStartMono));
      recordLocalRateLimitWait(
        state.rateLimiter,
        partitionKey,
        blocked.reason,
        actualWaitMs,
        isNewLogicalWait
      );
      if (isNewLogicalWait) {
        recordDiagnosticEventInternal(state, {
          eventType: "RATE_LIMIT_WAIT",
          requestType: task,
          outcome: "queued",
          durationMs: actualWaitMs,
          attempt,
          errorCategory: null,
          statusCode: null,
          reason: blocked.reason,
        });
      }
    }
  };

  for (;;) {
    if (signal.aborted) {
      throw new GeminiAbortError();
    }

    // Step 1: Non-mutating check OUTSIDE active concurrency slot.
    const check = inspectRateLimitAvailability(
      state.rateLimiter,
      partitionKey,
      config,
      estimatedInputTokens
    );

    if (!check.allowed) {
      await handleBlockedRateCheck(check);
      continue;
    }

    // Step 2 & 3: FIFO-fair atomic slot + rate-budget reservation.
    // - If a slot is free and waitQueue is empty: commits slot + budget synchronously.
    // - If busy (or waiters exist): enters bounded FIFO waitQueue (MAX_CONCURRENT_REQUESTS=2,
    //   MAX_QUEUE_SIZE=20, MAX_QUEUE_WAIT_MS=15000) and commits slot + budget synchronously
    //   inside releaseSlot() -> waiter.grant() with zero microtask TOCTOU gap.
    const outcome = await enqueueRateAwareConcurrencyWaiter({
      task,
      signal,
      queueWaitMs,
      tryReserve: () =>
        tryReserveRateBudget(state.rateLimiter, partitionKey, config, estimatedInputTokens),
    });

    if (outcome.granted) {
      if (signal.aborted) {
        outcome.reservation.cancelBeforeDispatch();
        outcome.release();
        throw new GeminiAbortError();
      }
      return { release: outcome.release, reservation: outcome.reservation };
    }

    // Blocked upon waking in FIFO order (no concurrency slot was acquired):
    await handleBlockedRateCheck(outcome.blocked);
  }
}

async function runWithConcurrencyAndRetry<T>(
  operation: (signal: AbortSignal, reservation: RateLimitReservationHandle) => Promise<T>,
  signal: AbortSignal,
  options?: {
    task?: GeminiTaskKind;
    maxRetries?: number;
    queueWaitMs?: number;
    maxRateWaitMs?: number;
    modelName?: string;
    estimatedInputTokens?: number;
    onDispatched?: (attempt: number) => void;
  }
): Promise<T> {
  const state = getRuntimeState();
  const obs = getObservabilityState(state);
  const task: GeminiTaskKind = options?.task ?? "translation";
  const queueWaitMs = options?.queueWaitMs ?? MAX_QUEUE_WAIT_MS;
  const maxRateWaitMs = options?.maxRateWaitMs ?? MAX_BACKOFF_MS;
  const effectiveModel = options?.modelName || GEMINI_MODEL;
  const estimatedInputTokens = options?.estimatedInputTokens ?? 64;

  if (signal.aborted) {
    throw new GeminiAbortError();
  }

  const initialConfig = readValidatedQuotaConfig();
  const maxRetries =
    options?.maxRetries !== undefined
      ? options.maxRetries
      : (initialConfig.maxRetries ?? MAX_RETRIES);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal.aborted) {
      throw new GeminiAbortError();
    }

    const config = attempt === 0 ? initialConfig : readValidatedQuotaConfig();
    const partition = resolveQuotaPartition(
      getApiKeyFingerprint(),
      effectiveModel,
      config.projectPartitionId
    );

    const { release, reservation } = await acquireRateBudgetAndSlot({
      task,
      attempt,
      signal,
      partitionKey: partition.key,
      config,
      estimatedInputTokens,
      queueWaitMs,
      maxRateWaitMs,
    });

    let failed = false;
    let attemptError: unknown = null;
    let countedDispatch = false;
    const trackedReservation: RateLimitReservationHandle = {
      partitionKey: reservation.partitionKey,
      estimatedInputTokens: reservation.estimatedInputTokens,
      get dispatched() {
        return reservation.dispatched;
      },
      markDispatched: () => {
        if (!countedDispatch) {
          countedDispatch = true;
          state.telemetry.geminiCalls += 1;
          obs.lifecycle.geminiDispatches += 1;
          if (attempt === 0) {
            obs.lifecycle.initialDispatches += 1;
          } else {
            obs.lifecycle.retryDispatches += 1;
          }
          options?.onDispatched?.(attempt);
        }
        reservation.markDispatched();
      },
      cancelBeforeDispatch: () => reservation.cancelBeforeDispatch(),
      reconcileActual: (usage) => reservation.reconcileActual(usage),
      reconcileFailure: (usage) => reservation.reconcileFailure(usage),
    };

    try {
      if (signal.aborted) {
        trackedReservation.cancelBeforeDispatch();
        throw new GeminiAbortError();
      }
      const result = await operation(signal, trackedReservation);
      obs.lifecycle.responsesReceived += 1;
      trackedReservation.reconcileActual();
      recordPartitionOutboundSuccess(state.rateLimiter, partition.key);
      return result;
    } catch (err) {
      failed = true;
      attemptError = err;
      trackedReservation.reconcileFailure(extractUsageMetadataFromError(err));
    } finally {
      release();
    }

    if (failed) {
      const classified = classifyGeminiError(attemptError);

      if (signal.aborted || classified.category === "ABORTED") {
        throw new GeminiAbortError();
      }
      if (
        classified.category === "QUEUE_TIMEOUT" ||
        classified.category === "QUEUE_OVERLOADED" ||
        isGeminiLocalRateLimitError(attemptError)
      ) {
        throw attemptError;
      }

      const isProviderQuotaOrRateLimit =
        classified.category === "RATE_LIMIT_TRANSIENT" ||
        classified.category === "QUOTA_EXHAUSTED_DAILY" ||
        classified.category === "QUOTA_LIMIT_ZERO";

      if (isProviderQuotaOrRateLimit) {
        state.telemetry.rateLimitErrors += 1;
      }

      if (classified.category === "REQUEST_TIMEOUT") {
        recordDiagnosticEventInternal(state, {
          eventType: "REQUEST_TIMEOUT",
          requestType: task,
          outcome: "failure",
          durationMs: null,
          attempt,
          errorCategory: "REQUEST_TIMEOUT",
          statusCode: classified.httpStatus,
          reason: "request_timeout",
        });
      } else {
        recordDiagnosticEventInternal(state, {
          eventType: "PROVIDER_ERROR",
          requestType: task,
          outcome: "failure",
          durationMs: null,
          attempt,
          errorCategory: classified.category,
          statusCode: classified.upstreamStatus ?? classified.httpStatus,
          reason: "provider_error",
        });
      }

      // Process-local Adaptive Cooldown triggers ONLY for verified transient 429 rate limits,
      // NEVER for daily quota exhaustion, limit: 0, billing, auth, or local queue errors.
      let effectiveCooldownMs = 0;
      if (classified.category === "RATE_LIMIT_TRANSIENT") {
        const cooldownResult = recordTransientRateLimitCooldownWithMeta(
          state.rateLimiter,
          partition.key,
          classified.retryAfterMs
        );
        effectiveCooldownMs = cooldownResult.durationMs;
        if (cooldownResult.action === "activated" || cooldownResult.action === "extended") {
          recordDiagnosticEventInternal(state, {
            eventType:
              cooldownResult.action === "activated"
                ? "COOLDOWN_ACTIVATED"
                : "COOLDOWN_EXTENDED",
            requestType: task,
            outcome: "throttled",
            durationMs: effectiveCooldownMs,
            attempt,
            errorCategory: "RATE_LIMIT_TRANSIENT",
            statusCode: 429,
            reason:
              cooldownResult.action === "activated"
                ? "cooldown_activated"
                : "cooldown_extended",
          });
        }
      }

      const providerWaitMs = classified.retryAfterMs ?? 0;
      const effectiveClassification: GeminiErrorClassification =
        effectiveCooldownMs > providerWaitMs
          ? {
              ...classified,
              retryAfterMs: effectiveCooldownMs,
              retryAfterSeconds: retryMsToSeconds(effectiveCooldownMs),
            }
          : classified;

      if (classified.retryable && attempt < maxRetries) {
        const requiredWaitMs = Math.max(providerWaitMs, effectiveCooldownMs);

        // Never shorten a provider-requested retry delay or active partition cooldown
        // that exceeds our local backoff budget. Fail fast without inflating telemetry.retries
        // or sleeping needlessly before an inevitable cooldown rejection.
        if (requiredWaitMs > MAX_BACKOFF_MS) {
          throw toSanitizedGeminiError(effectiveClassification, attemptError);
        }

        state.telemetry.retries += 1;
        const baseDelayMs = computeRetryDelayMs(attempt, classified.retryAfterMs);
        const delayMs = Math.min(MAX_BACKOFF_MS, Math.max(baseDelayMs, effectiveCooldownMs));
        recordDiagnosticEventInternal(state, {
          eventType: "RETRY_SCHEDULED",
          requestType: task,
          outcome: "retry",
          durationMs: delayMs,
          attempt: attempt + 1,
          errorCategory: classified.category,
          statusCode: classified.upstreamStatus ?? classified.httpStatus,
          reason: "retry_backoff",
        });
        await sleepWithSignal(delayMs, signal);
        continue;
      }

      throw toSanitizedGeminiError(effectiveClassification, attemptError);
    }
  }
  throw new GeminiTranslationError("ไม่สามารถเชื่อมต่อกับ Gemini API ได้");
}

function recordTerminalRequestOutcome(
  state: KotobaGeminiRuntimeState,
  params: {
    task: GeminiTaskKind;
    startedAtMono: number;
    outcome: "success" | "aborted" | "failure";
    successSource?: "cache" | "dedup" | "upstream";
    postDispatchAbort?: boolean;
    error?: unknown;
  }
): void {
  const obs = getObservabilityState(state);
  const durationMs = Math.max(0, Math.round(performance.now() - params.startedAtMono));
  recordLatencySample(obs, durationMs);

  if (params.outcome === "success") {
    obs.lifecycle.completed += 1;
    if (params.successSource === "cache") {
      obs.lifecycle.completedFromCache += 1;
    } else if (params.successSource === "dedup") {
      obs.lifecycle.completedFromDedup += 1;
    } else {
      obs.lifecycle.completedFromUpstream += 1;
    }
    recordDiagnosticEventInternal(state, {
      eventType: "REQUEST_COMPLETED",
      requestType: params.task,
      outcome: "success",
      durationMs,
      attempt: null,
      errorCategory: null,
      statusCode: 200,
      reason:
        params.successSource === "cache"
          ? "cache_hit"
          : params.successSource === "dedup"
            ? "dedup_hit"
            : "upstream_ok",
    });
    return;
  }

  if (params.outcome === "aborted") {
    obs.lifecycle.aborted += 1;
    if (params.postDispatchAbort) {
      obs.lifecycle.abortedPostDispatch += 1;
    } else {
      obs.lifecycle.abortedPreDispatch += 1;
    }
    recordDiagnosticEventInternal(state, {
      eventType: "CLIENT_ABORTED",
      requestType: params.task,
      outcome: "aborted",
      durationMs,
      attempt: null,
      errorCategory: "ABORTED",
      statusCode: 499,
      reason: params.postDispatchAbort ? "post_dispatch" : "pre_dispatch",
    });
    return;
  }

  obs.lifecycle.failed += 1;
  const err = params.error;
  const classified = classifyGeminiError(err);

  if (classified.category === "QUEUE_OVERLOADED" || isGeminiQueueOverflowError(err)) {
    obs.lifecycle.queueOverflow += 1;
  } else if (classified.category === "QUEUE_TIMEOUT" || isGeminiQueueTimeoutError(err)) {
    obs.lifecycle.queueTimeout += 1;
  } else if (isGeminiLocalRateLimitError(err)) {
    if ((err as GeminiLocalRateLimitError).localReason === "COOLDOWN") {
      obs.lifecycle.cooldownRejected += 1;
    } else {
      obs.lifecycle.rateLimitRejected += 1;
    }
  } else if (classified.category === "REQUEST_TIMEOUT" || err instanceof GeminiTimeoutError) {
    obs.lifecycle.requestTimeout += 1;
  } else if (
    classified.category === "RATE_LIMIT_TRANSIENT" ||
    classified.category === "QUOTA_EXHAUSTED_DAILY" ||
    classified.category === "QUOTA_LIMIT_ZERO" ||
    classified.category === "SERVICE_UNAVAILABLE" ||
    classified.category === "AUTH_ERROR" ||
    classified.category === "MODEL_NOT_FOUND" ||
    classified.category === "INVALID_REQUEST" ||
    classified.category === "CONTENT_BLOCKED"
  ) {
    obs.lifecycle.providerError += 1;
  } else {
    obs.lifecycle.otherFailed += 1;
  }

  recordDiagnosticEventInternal(state, {
    eventType: "REQUEST_FAILED",
    requestType: params.task,
    outcome: "failure",
    durationMs,
    attempt: null,
    errorCategory: classified.category,
    statusCode: classified.httpStatus,
    reason: isGeminiLocalRateLimitError(err)
      ? (err as GeminiLocalRateLimitError).localReason
      : classified.category === "QUEUE_OVERLOADED"
        ? "queue_overflow"
        : classified.category === "QUEUE_TIMEOUT"
          ? "queue_timeout"
          : classified.category === "REQUEST_TIMEOUT"
            ? "request_timeout"
            : "provider_error",
  });
}

// -------------------------------------------------------------
// Reference-Counted In-Flight Deduplication + Cache Coordinator
// -------------------------------------------------------------

function runInFlightDeduplicated<T>(params: {
  task: GeminiTaskKind;
  startedAtMono: number;
  cacheKey: string;
  callerSignal?: AbortSignal;
  maxRetries?: number;
  queueWaitMs?: number;
  maxRateWaitMs?: number;
  modelName?: string;
  estimatedInputTokens?: number;
  onSuccess?: (value: T) => void;
  execute: (sharedSignal: AbortSignal, reservation: RateLimitReservationHandle) => Promise<T>;
}): Promise<T> {
  const {
    task,
    startedAtMono,
    cacheKey,
    callerSignal,
    maxRetries,
    queueWaitMs,
    maxRateWaitMs,
    modelName,
    estimatedInputTokens,
    onSuccess,
    execute,
  } = params;
  const state = getRuntimeState();
  const obs = getObservabilityState(state);

  obs.lifecycle.dedupChecked += 1;
  const existing = state.inFlightRequests.get(cacheKey) as InFlightEntry<T> | undefined;
  let inFlight =
    existing && !existing.sharedController.signal.aborted ? existing : undefined;
  const joinedDedup = Boolean(inFlight);

  if (inFlight) {
    state.telemetry.inFlightDedupHits += 1;
    obs.lifecycle.dedupSubscribersJoined += 1;
  } else {
    const sharedController = new AbortController();
    const subscribers = new Set<symbol>();
    let createdEntry!: InFlightEntry<T>;
    const sharedPromise = runWithConcurrencyAndRetry(
      (signal, reservation) => execute(signal, reservation),
      sharedController.signal,
      {
        task,
        maxRetries,
        queueWaitMs,
        maxRateWaitMs,
        modelName,
        estimatedInputTokens,
        onDispatched: () => {
          if (createdEntry) {
            createdEntry.dispatchedOnce = true;
          }
        },
      }
    )
      .then((value) => {
        onSuccess?.(value);
        return value;
      })
      .finally(() => {
        if (state.inFlightRequests.get(cacheKey) === createdEntry) {
          state.inFlightRequests.delete(cacheKey);
        }
      });

    createdEntry = {
      promise: sharedPromise,
      sharedController,
      subscribers,
      dispatchedOnce: false,
    };
    inFlight = createdEntry;
    state.inFlightRequests.set(cacheKey, createdEntry);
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
      state.telemetry.abortedRequests += 1;
      const wasDispatched = Boolean(currentInFlight.dispatchedOnce);
      if (currentInFlight.subscribers.size === 0) {
        if (state.inFlightRequests.get(cacheKey) === currentInFlight) {
          state.inFlightRequests.delete(cacheKey);
        }
        currentInFlight.sharedController.abort();
      }
      recordTerminalRequestOutcome(state, {
        task,
        startedAtMono,
        outcome: "aborted",
        postDispatchAbort: wasDispatched,
      });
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
        recordTerminalRequestOutcome(state, {
          task,
          startedAtMono,
          outcome: "success",
          successSource: joinedDedup ? "dedup" : "upstream",
        });
        resolve(result);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanupCallerAbort();
        currentInFlight.subscribers.delete(subscriberId);
        if (isGeminiAbortError(err)) {
          recordTerminalRequestOutcome(state, {
            task,
            startedAtMono,
            outcome: "aborted",
            postDispatchAbort: Boolean(currentInFlight.dispatchedOnce),
          });
        } else {
          recordTerminalRequestOutcome(state, {
            task,
            startedAtMono,
            outcome: "failure",
            error: err,
          });
        }
        reject(err);
      }
    );
  });
}

async function executeSmartGeminiTask<T>(params: {
  task: Exclude<GeminiTaskKind, "status">;
  cacheKey: string;
  cache: CacheStore<T>;
  shouldCache?: (value: T) => boolean;
  callerSignal?: AbortSignal;
  queueWaitMs?: number;
  maxRateWaitMs?: number;
  modelName?: string;
  tokenEstimate?: TokenBudgetEstimate;
  execute: (sharedSignal: AbortSignal, reservation: RateLimitReservationHandle) => Promise<T>;
}): Promise<T> {
  const {
    task,
    cacheKey,
    cache,
    shouldCache,
    callerSignal,
    queueWaitMs,
    maxRateWaitMs,
    modelName,
    tokenEstimate,
    execute,
  } = params;
  const state = getRuntimeState();
  const obs = getObservabilityState(state);
  const startedAtMono = performance.now();

  state.telemetry.totalRequests += 1;
  state.telemetry.tasks[task] += 1;
  obs.lifecycle.requestsReceived += 1;

  if (callerSignal?.aborted) {
    state.telemetry.abortedRequests += 1;
    recordTerminalRequestOutcome(state, {
      task,
      startedAtMono,
      outcome: "aborted",
      postDispatchAbort: false,
    });
    throw new GeminiAbortError();
  }

  obs.lifecycle.cacheChecked += 1;
  const cachedValue = cache.get(cacheKey);
  if (cachedValue !== undefined) {
    state.telemetry.cacheHits += 1;
    obs.lifecycle.cacheHits += 1;
    recordTerminalRequestOutcome(state, {
      task,
      startedAtMono,
      outcome: "success",
      successSource: "cache",
    });
    return cachedValue;
  }
  obs.lifecycle.cacheMisses += 1;

  return runInFlightDeduplicated({
    task,
    startedAtMono,
    cacheKey,
    callerSignal,
    queueWaitMs,
    maxRateWaitMs,
    modelName,
    estimatedInputTokens: tokenEstimate?.estimatedInputTokens,
    onSuccess: (value) => {
      if (!shouldCache || shouldCache(value)) {
        cache.set(cacheKey, value);
      }
    },
    execute,
  });
}

const BLOCKED_FINISH_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "LANGUAGE",
  "PROHIBITED_CONTENT",
  "SPII",
  "BLOCKLIST",
]);

const modelsWithoutThinkingConfig = new Set<string>();

/**
 * Resolves `thinkingConfig` for OCR / status calls to disable hidden reasoning tokens
 * (`thinkingBudget: 0`) on thinking-capable Gemini models (2.5+, 3+, `-latest` aliases),
 * while safely omitting `thinkingConfig` on legacy non-thinking models (1.5 / 2.0) or
 * when disabled via `GEMINI_OCR_THINKING_BUDGET=none`.
 */
export function resolveOcrThinkingConfig(
  modelName: string,
  env: Record<string, string | undefined> = process.env
): { thinkingBudget: number } | undefined {
  const normalizedModel = typeof modelName === "string" ? modelName.trim().toLowerCase() : "";
  if (normalizedModel && modelsWithoutThinkingConfig.has(normalizedModel)) {
    return undefined;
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

  return { thinkingBudget: 0 };
}

/**
 * Detects HTTP 400 errors caused by sending `thinkingConfig` to a model that does not support it.
 */
export function isUnsupportedThinkingConfigError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const status = (err as { status?: unknown }).status;
  if (typeof status === "number" && status !== 400) return false;
  const lower = err.message.toLowerCase();
  return (
    (lower.includes("thinkingconfig") ||
      lower.includes("thinking_config") ||
      lower.includes("thinkingbudget") ||
      lower.includes("thinking_budget") ||
      lower.includes("thinking is not supported") ||
      lower.includes("budget 0 is invalid")) &&
    (lower.includes("not supported") ||
      lower.includes("unknown name") ||
      lower.includes("invalid") ||
      lower.includes("cannot find field") ||
      lower.includes("not enabled") ||
      lower.includes("does not support"))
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
        const thinkingConfig = resolveOcrThinkingConfig(effectiveModel);
        const model = getGeminiModel({
          modelName: effectiveModel,
          generationConfig: {
            maxOutputTokens: 16,
            ...(thinkingConfig ? { thinkingConfig } : {}),
          },
        });
        reservation.markDispatched();
        let result: GenerateContentResponse;
        try {
          result = await withTimeout(
            (attemptSignal) => model.generateContent("ping", { signal: attemptSignal }),
            timeoutMs,
            "Gemini API status",
            sharedSignal
          );
        } catch (err) {
          if (thinkingConfig && isUnsupportedThinkingConfigError(err)) {
            modelsWithoutThinkingConfig.add(effectiveModel.trim().toLowerCase());
            result = await withTimeout(
              (attemptSignal) =>
                model.generateContent("ping", {
                  signal: attemptSignal,
                  configOverride: { thinkingConfig: undefined },
                }),
              timeoutMs,
              "Gemini API status",
              sharedSignal
            );
          } else {
            throw err;
          }
        }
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
