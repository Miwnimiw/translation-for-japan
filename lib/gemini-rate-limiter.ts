import { createHash } from "node:crypto";
import type { GenerateContentResponseUsageMetadata } from "@google/genai";

type UsageMetadata = GenerateContentResponseUsageMetadata;

// Server-only. Never import this file from a "use client" component.

export const RPM_WINDOW_MS = 60 * 1000;
export const TPM_WINDOW_MS = 60 * 1000;
export const RPD_WINDOW_MS = 24 * 60 * 60 * 1000;
export const PACIFIC_TIMEZONE = "America/Los_Angeles";
export const MAX_QUOTA_PARTITIONS = 32;
export const HARD_MAX_QUOTA_PARTITIONS = 64;
export const ADAPTIVE_COOLDOWN_BASE_MS = 2000;
export const MAX_ADAPTIVE_COOLDOWN_MS = 60 * 1000;
export const DEFAULT_MAX_RETRIES = 2;
export const MAX_ALLOWED_RETRIES = 5;
export const GEMINI_IMAGE_TILE_TOKENS = 258;
export const GEMINI_SMALL_IMAGE_MAX_EDGE_PX = 384;
export const GEMINI_IMAGE_TILE_EDGE_PX = 768;
export const MAX_IMAGE_DIMENSION_PX = 65536;
export const MAX_SUPPORTED_DATE_MS = 8_640_000_000_000_000;
// Conservative documented fallback (~6 tiles, e.g. 960x540 screenshot) when image dimensions are unavailable.
export const DEFAULT_OCR_FALLBACK_IMAGE_TOKENS = 6 * GEMINI_IMAGE_TILE_TOKENS;

export type RateLimitTaskKind = "translation" | "vocabulary" | "ocr" | "status";
export type QuotaPartitionScope = "project" | "api_key_fallback";
export type LocalRateLimitReason = "RPM" | "TPM" | "RPD" | "COOLDOWN";
export type RpdWindowMode = "pacific_calendar_day_process_local";

export interface QuotaConfig {
  maxRpm: number | null;
  maxTpm: number | null;
  maxRpd: number | null;
  maxRetries?: number | null;
  projectPartitionId: string | null;
  ocrFallbackInputTokens: number | null;
}

export interface QuotaPartitionIdentity {
  key: string;
  scope: QuotaPartitionScope;
  model: string;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

export type ImageEstimationMethod =
  | "dimensions_small"
  | "dimensions_tiled"
  | "configured_fallback"
  | "default_fallback";

export interface TokenBudgetEstimate {
  task: RateLimitTaskKind;
  estimatedInputTokens: number;
  estimatedOutputBudget: number;
  estimatedTextInputTokens: number;
  estimatedImageInputTokens: number;
  imageDimensions?: ImageDimensions;
  imageEstimationMethod?: ImageEstimationMethod;
  approximate: boolean;
}

export interface TpmWindowEntry {
  id: symbol;
  timestampMs: number;
  reservedTokens: number;
  actualTokens?: number;
  settled: boolean;
}

export interface QuotaPartitionStats {
  rpmWaits: number;
  rpmWaitTotalMs: number;
  rpmRejections: number;
  tpmWaits: number;
  tpmWaitTotalMs: number;
  tpmRejections: number;
  rpdRejections: number;
  cooldownActivations: number;
  cooldownExtensions: number;
  cooldownRejections: number;
  cooldownWaits: number;
  cooldownWaitTotalMs: number;
  reconciliationCount: number;
}

export interface QuotaPartitionState {
  rpmTimestamps: number[];
  rpdDayKey: string;
  rpdCount: number;
  tpmEntries: TpmWindowEntry[];
  cooldownUntilMs: number;
  consecutiveTransient429s: number;
  lastAccessMs: number;
  scope?: QuotaPartitionScope;
  model?: string;
  safeLabel?: string;
  stats?: QuotaPartitionStats;
}

export interface GeminiRateLimiterCounters {
  rateLimitWaits: number;
  localRateLimitRejections: number;
  estimatedInputTokens: number;
  actualInputTokens: number;
  rpmWaits: number;
  rpmWaitTotalMs: number;
  rpmRejections: number;
  tpmWaits: number;
  tpmWaitTotalMs: number;
  tpmRejections: number;
  rpdRejections: number;
  cooldownActivations: number;
  cooldownExtensions: number;
  cooldownRejections: number;
  cooldownWaits: number;
  cooldownWaitTotalMs: number;
  tokenReservationCount: number;
  tokenReservationRollbackCount: number;
  reconciliationCount: number;
  reconciledEstimatedInputTokens: number;
  positiveReconciliationCount: number;
  negativeReconciliationCount: number;
  exactReconciliationCount: number;
  missingUsageMetadataCount: number;
}

export interface GeminiRateLimiterStore {
  partitions: Map<string, QuotaPartitionState>;
  counters: GeminiRateLimiterCounters;
  nextPartitionOrdinal?: number;
  getNowMs: () => number;
  getWallClockMs: () => number;
}

export interface ReadOnlyQuotaPartitionDiagnostics {
  readonly safeLabel: string;
  readonly scope: QuotaPartitionScope;
  readonly model: string;
  readonly currentRpm: number;
  readonly currentTpm: number;
  readonly dailyRequests: number;
  readonly rpdDayKey: string;
  readonly activeTokenReservations: number;
  readonly outstandingReservationCount: number;
  readonly cooldownActive: boolean;
  readonly cooldownRemainingMs: number;
  readonly consecutiveTransient429s: number;
  readonly rpmWaits: number;
  readonly rpmWaitTotalMs: number;
  readonly rpmRejections: number;
  readonly tpmWaits: number;
  readonly tpmWaitTotalMs: number;
  readonly tpmRejections: number;
  readonly rpdRejections: number;
  readonly cooldownActivations: number;
  readonly cooldownExtensions: number;
  readonly cooldownRejections: number;
  readonly cooldownWaits: number;
  readonly cooldownWaitTotalMs: number;
  readonly reconciliationCount: number;
}

export interface ReadOnlyTokenReconciliationTelemetry {
  readonly estimatedInputTokensTotal: number;
  readonly allReservedEstimatedInputTokens: number;
  readonly actualPromptTokensTotal: number;
  readonly reconciledTokenDelta: number;
  readonly reconciliationCount: number;
  readonly positiveReconciliationCount: number;
  readonly negativeReconciliationCount: number;
  readonly exactReconciliationCount: number;
  readonly missingUsageMetadataCount: number;
  readonly tokenReservationCount: number;
  readonly tokenReservationRollbackCount: number;
  readonly activeTokenReservations: number;
  readonly outstandingReservationCount: number;
  readonly accountingNote: string;
}

export interface GeminiRateLimiterTelemetry {
  configValid: boolean;
  partitionScope: QuotaPartitionScope;
  rpdWindowMode: RpdWindowMode;
  rpmConfigured: boolean;
  rpmLimit: number | null;
  currentRpm: number;
  rpmRemaining: number | null;
  tpmConfigured: boolean;
  tpmLimit: number | null;
  currentTpm: number;
  tpmRemaining: number | null;
  rpdConfigured: boolean;
  rpdLimit: number | null;
  dailyRequests: number;
  rpdRemaining: number | null;
  activeTokenReservations: number;
  rateLimitWaits: number;
  localRateLimitRejections: number;
  estimatedInputTokens: number;
  actualInputTokens: number;
  cooldownActive: boolean;
  cooldownRemainingMs: number;
}

export interface ReadOnlyRateLimiterDiagnostics extends GeminiRateLimiterTelemetry {
  readonly capturedAtIso: string;
  readonly processLocalOnly: true;
  readonly currentModel: string;
  readonly currentRpdDayKey: string;
  readonly msUntilRpdReset: number;
  readonly partitionCount: number;
  readonly outstandingReservationCount: number;
  readonly consecutiveTransient429s: number;
  readonly cooldownExpiresAtIso: string | null;
  readonly maxRetriesConfigured: boolean;
  readonly configuredMaxRetries: number | null;
  readonly effectiveMaxRetries: number | null;
  readonly rpmWaits: number;
  readonly rpmWaitTotalMs: number;
  readonly rpmRejections: number;
  readonly tpmWaits: number;
  readonly tpmWaitTotalMs: number;
  readonly tpmRejections: number;
  readonly rpdRejections: number;
  readonly cooldownActivations: number;
  readonly cooldownExtensions: number;
  readonly cooldownRejections: number;
  readonly cooldownWaits: number;
  readonly cooldownWaitTotalMs: number;
  readonly tokenReconciliation: ReadOnlyTokenReconciliationTelemetry;
  readonly partitions: readonly ReadOnlyQuotaPartitionDiagnostics[];
}

export interface RateLimitCheckBlocked {
  allowed: false;
  reason: LocalRateLimitReason;
  waitMs: number;
  exceedsWindowCapacity?: boolean;
}

export interface RateLimitReservationHandle {
  readonly partitionKey: string;
  readonly estimatedInputTokens: number;
  readonly dispatched: boolean;
  markDispatched: () => void;
  cancelBeforeDispatch: () => void;
  reconcileActual: (usage?: UsageMetadata | null) => void;
  reconcileFailure: (usage?: UsageMetadata | null) => void;
}

export type RateLimitReserveResult =
  | { allowed: true; reservation: RateLimitReservationHandle }
  | RateLimitCheckBlocked;

export class InvalidQuotaConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidQuotaConfigError";
  }
}

const pacificDateTimeFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: PACIFIC_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const MIN_SAFE_PACIFIC_ARITHMETIC_MS = -59_011_459_200_000; // 0100-01-01T00:00:00.000Z (avoids BCE era sign loss and 2-digit Date.UTC year offset)
const SAFE_NEXT_MIDNIGHT_WALL_CLOCK_BOUND_MS = MAX_SUPPORTED_DATE_MS - 2 * RPD_WINDOW_MS;

function resolveSafeWallClockMs(
  wallClockMs: number,
  minMs = -MAX_SUPPORTED_DATE_MS,
  maxMs = MAX_SUPPORTED_DATE_MS
): number {
  if (
    typeof wallClockMs !== "number" ||
    !Number.isFinite(wallClockMs) ||
    wallClockMs < minMs ||
    wallClockMs > maxMs
  ) {
    return Date.now();
  }
  const probe = new Date(wallClockMs);
  if (Number.isNaN(probe.getTime())) {
    return Date.now();
  }
  return wallClockMs;
}

function getPacificDateParts(wallClockMs: number): {
  dayKey: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const safeMs = resolveSafeWallClockMs(wallClockMs, -MAX_SUPPORTED_DATE_MS, MAX_SUPPORTED_DATE_MS);
  const parts = pacificDateTimeFormatter.formatToParts(new Date(safeMs));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
  }

  const dayKey = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { dayKey, year, month, day, hour, minute, second };
}

export function getPacificDayKey(wallClockMs: number): string {
  return getPacificDateParts(wallClockMs).dayKey;
}

/**
 * Computes exact milliseconds remaining until the next 00:00:00 America/Los_Angeles
 * (handles 23h Spring-Forward, 24h standard, and 25h Fall-Back DST transitions).
 */
export function msUntilNextPacificMidnight(wallClockMs: number): number {
  const safeMs = resolveSafeWallClockMs(
    wallClockMs,
    MIN_SAFE_PACIFIC_ARITHMETIC_MS,
    SAFE_NEXT_MIDNIGHT_WALL_CLOCK_BOUND_MS
  );
  const current = getPacificDateParts(safeMs);
  const nextDateUtcMidnight = Date.UTC(current.year, current.month - 1, current.day + 1, 0, 0, 0);

  // Midnight in America/Los_Angeles is always either UTC-7 (PDT) or UTC-8 (PST).
  const candidatePdt = nextDateUtcMidnight + 7 * 60 * 60 * 1000;
  const pdtParts = getPacificDateParts(candidatePdt);
  const nextMidnightUtcMs =
    pdtParts.hour === 0 && pdtParts.minute === 0 && pdtParts.second === 0
      ? candidatePdt
      : nextDateUtcMidnight + 8 * 60 * 60 * 1000;

  const remainingMs = Math.ceil(nextMidnightUtcMs - safeMs);
  if (!Number.isFinite(remainingMs) || remainingMs <= 0 || remainingMs > 25 * 60 * 60 * 1000) {
    return msUntilNextPacificMidnight(Date.now());
  }
  return Math.max(1, remainingMs);
}

const RATE_LIMITER_COUNTER_FIELDS: ReadonlyArray<keyof GeminiRateLimiterCounters> = [
  "rateLimitWaits",
  "localRateLimitRejections",
  "estimatedInputTokens",
  "actualInputTokens",
  "rpmWaits",
  "rpmWaitTotalMs",
  "rpmRejections",
  "tpmWaits",
  "tpmWaitTotalMs",
  "tpmRejections",
  "rpdRejections",
  "cooldownActivations",
  "cooldownExtensions",
  "cooldownRejections",
  "cooldownWaits",
  "cooldownWaitTotalMs",
  "tokenReservationCount",
  "tokenReservationRollbackCount",
  "reconciliationCount",
  "reconciledEstimatedInputTokens",
  "positiveReconciliationCount",
  "negativeReconciliationCount",
  "exactReconciliationCount",
  "missingUsageMetadataCount",
];

const PARTITION_STAT_FIELDS: ReadonlyArray<keyof QuotaPartitionStats> = [
  "rpmWaits",
  "rpmWaitTotalMs",
  "rpmRejections",
  "tpmWaits",
  "tpmWaitTotalMs",
  "tpmRejections",
  "rpdRejections",
  "cooldownActivations",
  "cooldownExtensions",
  "cooldownRejections",
  "cooldownWaits",
  "cooldownWaitTotalMs",
  "reconciliationCount",
];

function createEmptyRateLimiterCounters(): GeminiRateLimiterCounters {
  return {
    rateLimitWaits: 0,
    localRateLimitRejections: 0,
    estimatedInputTokens: 0,
    actualInputTokens: 0,
    rpmWaits: 0,
    rpmWaitTotalMs: 0,
    rpmRejections: 0,
    tpmWaits: 0,
    tpmWaitTotalMs: 0,
    tpmRejections: 0,
    rpdRejections: 0,
    cooldownActivations: 0,
    cooldownExtensions: 0,
    cooldownRejections: 0,
    cooldownWaits: 0,
    cooldownWaitTotalMs: 0,
    tokenReservationCount: 0,
    tokenReservationRollbackCount: 0,
    reconciliationCount: 0,
    reconciledEstimatedInputTokens: 0,
    positiveReconciliationCount: 0,
    negativeReconciliationCount: 0,
    exactReconciliationCount: 0,
    missingUsageMetadataCount: 0,
  };
}

function createEmptyPartitionStats(): QuotaPartitionStats {
  return {
    rpmWaits: 0,
    rpmWaitTotalMs: 0,
    rpmRejections: 0,
    tpmWaits: 0,
    tpmWaitTotalMs: 0,
    tpmRejections: 0,
    rpdRejections: 0,
    cooldownActivations: 0,
    cooldownExtensions: 0,
    cooldownRejections: 0,
    cooldownWaits: 0,
    cooldownWaitTotalMs: 0,
    reconciliationCount: 0,
  };
}

function sanitizeSafeModelLabel(rawModel: string): string {
  const cleaned = rawModel
    .trim()
    .replace(/^models\//i, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "");
  return cleaned ? cleaned.slice(0, 64) : "unknown-model";
}

function parseSafePartitionMetaFromKey(partitionKey: string): {
  scope: QuotaPartitionScope;
  model: string;
} {
  const scope: QuotaPartitionScope = partitionKey.startsWith("proj:")
    ? "project"
    : "api_key_fallback";
  const sepIdx = partitionKey.indexOf("|");
  const rawModel = sepIdx !== -1 ? partitionKey.slice(sepIdx + 1) : "unknown-model";
  return {
    scope,
    model: sanitizeSafeModelLabel(rawModel),
  };
}

function allocatePartitionOrdinal(store: GeminiRateLimiterStore): number {
  const current =
    typeof store.nextPartitionOrdinal === "number" &&
    Number.isInteger(store.nextPartitionOrdinal) &&
    store.nextPartitionOrdinal >= 1
      ? store.nextPartitionOrdinal
      : 1;
  store.nextPartitionOrdinal = current + 1;
  return current;
}

function ensurePartitionMetadataInPlace(
  store: GeminiRateLimiterStore,
  partitionKey: string,
  partition: QuotaPartitionState
): QuotaPartitionStats {
  const meta = parseSafePartitionMetaFromKey(partitionKey);
  if (partition.scope !== "project" && partition.scope !== "api_key_fallback") {
    partition.scope = meta.scope;
  }
  if (typeof partition.model !== "string" || !partition.model) {
    partition.model = meta.model;
  }
  if (typeof partition.safeLabel !== "string" || !partition.safeLabel) {
    const ordinal = allocatePartitionOrdinal(store);
    partition.safeLabel = `${partition.scope}:#${ordinal}/${partition.model}`;
  }
  if (typeof partition.stats !== "object" || partition.stats === null) {
    partition.stats = createEmptyPartitionStats();
  } else {
    const s = partition.stats as unknown as Record<string, unknown>;
    for (const field of PARTITION_STAT_FIELDS) {
      if (typeof s[field] !== "number" || !Number.isFinite(s[field]) || (s[field] as number) < 0) {
        s[field] = 0;
      }
    }
  }
  return partition.stats;
}

function readSafeFiniteCounter(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function createInitialRateLimiterStore(): GeminiRateLimiterStore {
  return {
    partitions: new Map<string, QuotaPartitionState>(),
    counters: createEmptyRateLimiterCounters(),
    nextPartitionOrdinal: 1,
    getNowMs: () => performance.now(),
    getWallClockMs: () => Date.now(),
  };
}

export function isRateLimiterStoreLike(value: unknown): value is GeminiRateLimiterStore {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (!(rec.partitions instanceof Map)) return false;
  if (typeof rec.counters !== "object" || rec.counters === null) return false;
  if (typeof rec.getNowMs !== "function") return false;
  if (typeof rec.getWallClockMs !== "function") return false;
  return true;
}

export function isRateLimiterStoreQrl4Ready(value: unknown): boolean {
  if (!isRateLimiterStoreLike(value)) return false;
  const c = value.counters as unknown as Record<string, unknown>;
  for (const field of RATE_LIMITER_COUNTER_FIELDS) {
    if (typeof c[field] !== "number" || !Number.isFinite(c[field])) {
      return false;
    }
  }
  if (
    typeof value.nextPartitionOrdinal !== "number" ||
    !Number.isInteger(value.nextPartitionOrdinal) ||
    value.nextPartitionOrdinal < 1
  ) {
    return false;
  }
  for (const p of value.partitions.values()) {
    if (!p || typeof p.safeLabel !== "string" || !p.safeLabel || typeof p.stats !== "object" || p.stats === null) {
      return false;
    }
  }
  return true;
}

function getStoreWallClockMs(store: GeminiRateLimiterStore): number {
  const raw = typeof store.getWallClockMs === "function" ? store.getWallClockMs() : Date.now();
  return resolveSafeWallClockMs(raw);
}

export function ensureRateLimiterStoreInPlace(candidate: unknown): GeminiRateLimiterStore {
  if (typeof candidate !== "object" || candidate === null) {
    return createInitialRateLimiterStore();
  }
  const rec = candidate as Record<string, unknown>;
  if (!(rec.partitions instanceof Map) || typeof rec.counters !== "object" || rec.counters === null || typeof rec.getNowMs !== "function") {
    return createInitialRateLimiterStore();
  }
  if (typeof rec.getWallClockMs !== "function") {
    rec.getWallClockMs = () => Date.now();
  }
  const store = candidate as GeminiRateLimiterStore;
  if (
    typeof store.nextPartitionOrdinal !== "number" ||
    !Number.isInteger(store.nextPartitionOrdinal) ||
    store.nextPartitionOrdinal < 1
  ) {
    store.nextPartitionOrdinal = 1;
  }
  const c = store.counters as unknown as Record<string, unknown>;
  for (const field of RATE_LIMITER_COUNTER_FIELDS) {
    if (typeof c[field] !== "number" || !Number.isFinite(c[field]) || (c[field] as number) < 0) {
      c[field] = 0;
    }
  }
  const currentDayKey = getPacificDayKey(getStoreWallClockMs(store));
  store.partitions.forEach((p, key) => {
    const pRec = p as unknown as Record<string, unknown>;
    if (typeof pRec.rpdDayKey !== "string" || typeof pRec.rpdCount !== "number" || !Number.isFinite(pRec.rpdCount)) {
      const legacyCount = Array.isArray(pRec.rpdTimestamps) ? pRec.rpdTimestamps.length : 0;
      pRec.rpdDayKey = currentDayKey;
      pRec.rpdCount = legacyCount;
    }
    ensurePartitionMetadataInPlace(store, key, p);
  });
  return store;
}

function parseOptionalPositiveIntegerEnv(name: string): number | null {
  const raw = process.env[name];
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) {
    throw new InvalidQuotaConfigError(
      `ค่าคอนฟิก ${name} ไม่ถูกต้อง (ต้องเป็นจำนวนเต็มบวกมากกว่า 0)`
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new InvalidQuotaConfigError(
      `ค่าคอนฟิก ${name} ไม่ถูกต้อง (ต้องเป็นจำนวนเต็มบวกมากกว่า 0)`
    );
  }
  return parsed;
}

function parseOptionalPartitionIdEnv(name: string): string | null {
  const raw = process.env[name];
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (trimmed.length > 128 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new InvalidQuotaConfigError(
      `ค่าคอนฟิก ${name} ไม่ถูกต้อง (ความยาวต้องไม่เกิน 128 ตัวอักษรและไม่มีอักขระควบคุม)`
    );
  }
  return trimmed;
}

function parseOptionalNonNegativeIntegerEnv(name: string, maxValue: number): number | null {
  const raw = process.env[name];
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) {
    throw new InvalidQuotaConfigError(
      `ค่าคอนฟิก ${name} ไม่ถูกต้อง (ต้องเป็นจำนวนเต็มตั้งแต่ 0 ถึง ${maxValue})`
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maxValue) {
    throw new InvalidQuotaConfigError(
      `ค่าคอนฟิก ${name} ไม่ถูกต้อง (ต้องเป็นจำนวนเต็มตั้งแต่ 0 ถึง ${maxValue})`
    );
  }
  return parsed;
}

export function readQuotaConfig(): QuotaConfig {
  return {
    maxRpm: parseOptionalPositiveIntegerEnv("GEMINI_MAX_RPM"),
    maxTpm: parseOptionalPositiveIntegerEnv("GEMINI_MAX_TPM"),
    maxRpd: parseOptionalPositiveIntegerEnv("GEMINI_MAX_RPD"),
    maxRetries: parseOptionalNonNegativeIntegerEnv("GEMINI_MAX_RETRIES", MAX_ALLOWED_RETRIES),
    projectPartitionId: parseOptionalPartitionIdEnv("GEMINI_QUOTA_PARTITION_ID"),
    ocrFallbackInputTokens: parseOptionalPositiveIntegerEnv(
      "GEMINI_OCR_ESTIMATED_INPUT_TOKENS"
    ),
  };
}

/**
 * Safely reads quota config without throwing for non-blocking telemetry snapshots.
 */
export function readQuotaConfigSafe(): QuotaConfig | null {
  try {
    return readQuotaConfig();
  } catch {
    return null;
  }
}

export function resolveQuotaPartition(
  apiKeyFingerprint: string,
  model: string,
  projectPartitionId?: string | null
): QuotaPartitionIdentity {
  const strippedModel = model.trim().replace(/^models\//i, "");
  const normalizedModel = strippedModel ? strippedModel.toLowerCase() : "unknown-model";
  if (projectPartitionId) {
    const projectHash = createHash("sha256")
      .update(projectPartitionId)
      .digest("hex")
      .slice(0, 16);
    return {
      key: `proj:${projectHash}|${normalizedModel}`,
      scope: "project",
      model: normalizedModel,
    };
  }
  return {
    key: `key:${apiKeyFingerprint}|${normalizedModel}`,
    scope: "api_key_fallback",
    model: normalizedModel,
  };
}

// -------------------------------------------------------------
// Zero-Dependency Image Dimension Parser (PNG / JPEG / WEBP)
// -------------------------------------------------------------

export function parseImageDimensions(buffer?: Buffer | null): ImageDimensions | null {
  if (!buffer || buffer.length < 16) return null;

  // PNG: 8-byte signature + IHDR chunk (length strictly 13 at 8..11, width at 16..19, height at 20..23)
  if (
    buffer.length >= 24 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a &&
    buffer.readUInt32BE(8) === 13 &&
    buffer.toString("ascii", 12, 16) === "IHDR"
  ) {
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION_PX && height <= MAX_IMAGE_DIMENSION_PX) {
      return { width, height };
    }
    return null;
  }

  // WEBP: RIFF....WEBP (VP8L requires >= 25 bytes; VP8 and VP8X require >= 30 bytes)
  if (
    buffer.length >= 25 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    const riffSize = buffer.readUInt32LE(4);
    const chunkType = buffer.toString("ascii", 12, 16);
    const chunkSize = buffer.readUInt32LE(16);

    if (riffSize < 17) return null;

    if (chunkType === "VP8X" && buffer.length >= 30 && chunkSize === 10) {
      const width = 1 + buffer.readUIntLE(24, 3);
      const height = 1 + buffer.readUIntLE(27, 3);
      if (width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION_PX && height <= MAX_IMAGE_DIMENSION_PX) {
        return { width, height };
      }
      return null;
    }
    if (chunkType === "VP8L" && buffer.length >= 25 && chunkSize >= 5 && buffer[20] === 0x2f) {
      const bits = buffer.readUInt32LE(21);
      const width = 1 + (bits & 0x3fff);
      const height = 1 + ((bits >>> 14) & 0x3fff);
      if (width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION_PX && height <= MAX_IMAGE_DIMENSION_PX) {
        return { width, height };
      }
      return null;
    }
    if (
      chunkType === "VP8 " &&
      buffer.length >= 30 &&
      chunkSize >= 10 &&
      (buffer[20] & 0x01) === 0 &&
      buffer[23] === 0x9d &&
      buffer[24] === 0x01 &&
      buffer[25] === 0x2a
    ) {
      const width = buffer.readUInt16LE(26) & 0x3fff;
      const height = buffer.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION_PX && height <= MAX_IMAGE_DIMENSION_PX) {
        return { width, height };
      }
      return null;
    }
    return null;
  }

  // JPEG: SOI (FF D8) followed strictly by 0xFF-prefixed segments until SOF0..SOF3/SOF5..SOF7/SOF9..SOF11/SOF13..SOF15
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 3 < buffer.length) {
      // Every valid JPEG segment boundary must start with 0xFF (do not scan arbitrary garbage).
      if (buffer[offset] !== 0xff) {
        break;
      }
      while (offset < buffer.length && buffer[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= buffer.length) break;
      const marker = buffer[offset];
      offset += 1;

      // Start of Scan (0xDA), End of Image (0xD9), or byte stuffing (0x00) terminates header parsing.
      if (marker === 0xda || marker === 0xd9 || marker === 0x00) break;

      // Standalone markers without a length field (TEM 0x01, RST0..RST7 0xD0..0xD7, SOI 0xD8)
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        continue;
      }

      if (offset + 1 >= buffer.length) break;
      const segmentLength = buffer.readUInt16BE(offset);
      if (segmentLength < 2 || offset + segmentLength > buffer.length) break;

      const isSofMarker =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);

      if (isSofMarker && segmentLength >= 8) {
        const height = buffer.readUInt16BE(offset + 3);
        const width = buffer.readUInt16BE(offset + 5);
        if (width > 0 && height > 0 && width <= MAX_IMAGE_DIMENSION_PX && height <= MAX_IMAGE_DIMENSION_PX) {
          return { width, height };
        }
        return null;
      }

      offset += segmentLength;
    }
  }

  return null;
}

// -------------------------------------------------------------
// Task-Aware Conservative Local Token Estimator
// -------------------------------------------------------------

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let asciiCount = 0;
  let nonAsciiCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) {
      asciiCount += 1;
    } else {
      nonAsciiCount += 1;
    }
  }
  return Math.ceil(asciiCount / 3.5) + Math.ceil(nonAsciiCount * 1.1);
}

function isValidImageDimensionEdge(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_IMAGE_DIMENSION_PX
  );
}

/**
 * Estimates Gemini multimodal image input tokens using Gemini's 768x768 tiling rule:
 * - width <= 384 && height <= 384 => 258 tokens (single small tile)
 * - larger images => tiles = ceil(w / 768) * ceil(h / 768), 258 tokens/tile
 */
export function estimateImageInputTokensFromDimensions(dimensions: ImageDimensions): {
  tokens: number;
  method: "dimensions_small" | "dimensions_tiled";
} {
  if (
    typeof dimensions !== "object" ||
    dimensions === null ||
    !isValidImageDimensionEdge(dimensions.width) ||
    !isValidImageDimensionEdge(dimensions.height)
  ) {
    throw new InvalidQuotaConfigError(
      `ขนาดรูปภาพไม่ถูกต้องสำหรับคำนวณโทเค็น (width และ height ต้องเป็นจำนวนจำกัดที่มากกว่า 0 และไม่เกิน ${MAX_IMAGE_DIMENSION_PX} พิกเซล)`
    );
  }
  const { width, height } = dimensions;
  if (width <= GEMINI_SMALL_IMAGE_MAX_EDGE_PX && height <= GEMINI_SMALL_IMAGE_MAX_EDGE_PX) {
    return { tokens: GEMINI_IMAGE_TILE_TOKENS, method: "dimensions_small" };
  }
  const tilesX = Math.max(1, Math.ceil(width / GEMINI_IMAGE_TILE_EDGE_PX));
  const tilesY = Math.max(1, Math.ceil(height / GEMINI_IMAGE_TILE_EDGE_PX));
  const tiles = Math.min(64, tilesX * tilesY);
  return { tokens: tiles * GEMINI_IMAGE_TILE_TOKENS, method: "dimensions_tiled" };
}

export function estimateTaskTokenBudget(params: {
  task: RateLimitTaskKind;
  systemInstruction?: string;
  promptText?: string;
  schemaOverheadTokens?: number;
  maxOutputTokens?: number;
  imageBuffer?: Buffer;
  base64Data?: string;
  ocrFallbackInputTokens?: number | null;
}): TokenBudgetEstimate {
  const framingOverhead = 16 + (params.schemaOverheadTokens ?? 0);
  const textTokens =
    estimateTextTokens(params.systemInstruction ?? "") +
    estimateTextTokens(params.promptText ?? "") +
    framingOverhead;

  if (params.task === "ocr") {
    let probeBuffer = params.imageBuffer;
    if (!probeBuffer && params.base64Data) {
      // Decode only the leading header bytes needed to inspect PNG/JPEG/WEBP dimensions (96 KB cap).
      const prefixChars = Math.min(params.base64Data.length, 131072);
      const aligned = prefixChars - (prefixChars % 4);
      if (aligned > 0) {
        try {
          probeBuffer = Buffer.from(params.base64Data.slice(0, aligned), "base64");
        } catch {
          probeBuffer = undefined;
        }
      }
    }

    const dims = parseImageDimensions(probeBuffer);
    if (dims) {
      const imgEst = estimateImageInputTokensFromDimensions(dims);
      return {
        task: "ocr",
        estimatedInputTokens: textTokens + imgEst.tokens,
        estimatedOutputBudget: params.maxOutputTokens ?? 2048,
        estimatedTextInputTokens: textTokens,
        estimatedImageInputTokens: imgEst.tokens,
        imageDimensions: dims,
        imageEstimationMethod: imgEst.method,
        approximate: true,
      };
    }

    const configuredFallback = params.ocrFallbackInputTokens ?? null;
    const fallbackImageTokens =
      configuredFallback !== null ? configuredFallback : DEFAULT_OCR_FALLBACK_IMAGE_TOKENS;
    return {
      task: "ocr",
      estimatedInputTokens: textTokens + fallbackImageTokens,
      estimatedOutputBudget: params.maxOutputTokens ?? 2048,
      estimatedTextInputTokens: textTokens,
      estimatedImageInputTokens: fallbackImageTokens,
      imageEstimationMethod:
        configuredFallback !== null ? "configured_fallback" : "default_fallback",
      approximate: true,
    };
  }

  return {
    task: params.task,
    estimatedInputTokens: Math.max(1, textTokens),
    estimatedOutputBudget: params.maxOutputTokens ?? (params.task === "status" ? 16 : 2048),
    estimatedTextInputTokens: Math.max(1, textTokens),
    estimatedImageInputTokens: 0,
    approximate: true,
  };
}

// -------------------------------------------------------------
// Partition Store & Sliding Window Operations
// -------------------------------------------------------------

function createEmptyPartitionState(
  store: GeminiRateLimiterStore,
  partitionKey: string,
  nowMs: number,
  dayKey: string
): QuotaPartitionState {
  const meta = parseSafePartitionMetaFromKey(partitionKey);
  const ordinal = allocatePartitionOrdinal(store);
  return {
    rpmTimestamps: [],
    rpdDayKey: dayKey,
    rpdCount: 0,
    tpmEntries: [],
    cooldownUntilMs: 0,
    consecutiveTransient429s: 0,
    lastAccessMs: nowMs,
    scope: meta.scope,
    model: meta.model,
    safeLabel: `${meta.scope}:#${ordinal}/${meta.model}`,
    stats: createEmptyPartitionStats(),
  };
}

function prunePartition(partition: QuotaPartitionState, nowMs: number, currentDayKey: string): void {
  const rpmCutoff = nowMs - RPM_WINDOW_MS;
  while (partition.rpmTimestamps.length > 0 && partition.rpmTimestamps[0] <= rpmCutoff) {
    partition.rpmTimestamps.shift();
  }

  if (partition.rpdDayKey !== currentDayKey) {
    partition.rpdDayKey = currentDayKey;
    partition.rpdCount = 0;
  }

  const tpmCutoff = nowMs - TPM_WINDOW_MS;
  while (partition.tpmEntries.length > 0 && partition.tpmEntries[0].timestampMs <= tpmCutoff) {
    partition.tpmEntries.shift();
  }

  if (partition.cooldownUntilMs > 0 && nowMs >= partition.cooldownUntilMs) {
    partition.cooldownUntilMs = 0;
  }
}

function getEffectiveEntryTokens(entry: TpmWindowEntry): number {
  if (entry.settled && entry.actualTokens !== undefined) {
    return entry.actualTokens;
  }
  return entry.reservedTokens;
}

function sumPartitionTpm(partition: QuotaPartitionState): number {
  let total = 0;
  for (const entry of partition.tpmEntries) {
    total += getEffectiveEntryTokens(entry);
  }
  return total;
}

function sumActiveReservations(partition: QuotaPartitionState): number {
  let total = 0;
  for (const entry of partition.tpmEntries) {
    if (!entry.settled) {
      total += entry.reservedTokens;
    }
  }
  return total;
}

function evictIdlePartitionsIfNeeded(
  store: GeminiRateLimiterStore,
  nowMs: number,
  currentDayKey: string
): void {
  if (store.partitions.size < MAX_QUOTA_PARTITIONS) return;

  let oldestIdleKey: string | undefined;
  let oldestIdleAccess = Infinity;
  let oldestNonCriticalKey: string | undefined;
  let oldestNonCriticalAccess = Infinity;
  let oldestAnyKey: string | undefined;
  let oldestAnyAccess = Infinity;

  store.partitions.forEach((p, key) => {
    prunePartition(p, nowMs, currentDayKey);
    const hasActiveCooldown = p.cooldownUntilMs > nowMs;
    const hasActiveReservation = sumActiveReservations(p) > 0;
    const isIdle =
      p.rpmTimestamps.length === 0 &&
      p.rpdCount === 0 &&
      p.tpmEntries.length === 0 &&
      !hasActiveCooldown;

    if (isIdle && p.lastAccessMs < oldestIdleAccess) {
      oldestIdleAccess = p.lastAccessMs;
      oldestIdleKey = key;
    }
    if (!hasActiveCooldown && !hasActiveReservation && p.lastAccessMs < oldestNonCriticalAccess) {
      oldestNonCriticalAccess = p.lastAccessMs;
      oldestNonCriticalKey = key;
    }
    if (p.lastAccessMs < oldestAnyAccess) {
      oldestAnyAccess = p.lastAccessMs;
      oldestAnyKey = key;
    }
  });

  if (oldestIdleKey !== undefined) {
    store.partitions.delete(oldestIdleKey);
    return;
  }
  if (oldestNonCriticalKey !== undefined) {
    store.partitions.delete(oldestNonCriticalKey);
    return;
  }
  // Never evict an active cooldown or in-flight reservation unless we hit the hard safety cap.
  if (store.partitions.size >= HARD_MAX_QUOTA_PARTITIONS && oldestAnyKey !== undefined) {
    store.partitions.delete(oldestAnyKey);
  }
}

export function getOrCreatePartitionState(
  store: GeminiRateLimiterStore,
  partitionKey: string
): QuotaPartitionState {
  const nowMs = store.getNowMs();
  const currentDayKey = getPacificDayKey(getStoreWallClockMs(store));
  const existing = store.partitions.get(partitionKey);
  if (existing) {
    existing.lastAccessMs = nowMs;
    prunePartition(existing, nowMs, currentDayKey);
    ensurePartitionMetadataInPlace(store, partitionKey, existing);
    return existing;
  }
  evictIdlePartitionsIfNeeded(store, nowMs, currentDayKey);
  const created = createEmptyPartitionState(store, partitionKey, nowMs, currentDayKey);
  store.partitions.set(partitionKey, created);
  return created;
}

function normalizeEstimatedInputTokens(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new InvalidQuotaConfigError(
      "ค่าประมาณโทเค็นขาเข้า (estimatedInputTokens) ไม่ถูกต้อง (ต้องเป็นจำนวนจำกัดที่ไม่ติดลบ)"
    );
  }
  return Math.ceil(value);
}

function computeTpmWaitMs(
  partition: QuotaPartitionState,
  neededTokens: number,
  maxTpm: number,
  nowMs: number
): number {
  let current = sumPartitionTpm(partition);
  if (current + neededTokens <= maxTpm) return 0;

  // Entries are chronologically ordered; release oldest until capacity frees up.
  for (const entry of partition.tpmEntries) {
    current -= getEffectiveEntryTokens(entry);
    if (current + neededTokens <= maxTpm) {
      return Math.max(1, Math.ceil(entry.timestampMs + TPM_WINDOW_MS - nowMs));
    }
  }
  const oldest = partition.tpmEntries[0];
  return oldest ? Math.max(1, Math.ceil(oldest.timestampMs + TPM_WINDOW_MS - nowMs)) : 1;
}

/**
 * Pure non-mutating check of whether a partition currently has quota & cooldown clearance.
 */
export function inspectRateLimitAvailability(
  store: GeminiRateLimiterStore,
  partitionKey: string,
  config: QuotaConfig,
  estimatedInputTokens: number
): { allowed: true } | RateLimitCheckBlocked {
  const safeEstimated = normalizeEstimatedInputTokens(estimatedInputTokens);
  const nowMs = store.getNowMs();
  const wallClockMs = getStoreWallClockMs(store);
  const partition = getOrCreatePartitionState(store, partitionKey);

  // 1. Process-Local Adaptive Cooldown
  if (partition.cooldownUntilMs > nowMs) {
    return {
      allowed: false,
      reason: "COOLDOWN",
      waitMs: Math.max(1, Math.ceil(partition.cooldownUntilMs - nowMs)),
    };
  }

  // 2. RPD (America/Los_Angeles calendar-day local guard, aligned with Google midnight PT reset)
  if (config.maxRpd !== null && partition.rpdCount >= config.maxRpd) {
    return {
      allowed: false,
      reason: "RPD",
      waitMs: msUntilNextPacificMidnight(wallClockMs),
    };
  }

  // 3. RPM (Rolling 60s window)
  if (config.maxRpm !== null && partition.rpmTimestamps.length >= config.maxRpm) {
    const oldest = partition.rpmTimestamps[0];
    const waitMs =
      oldest !== undefined
        ? Math.max(1, Math.ceil(oldest + RPM_WINDOW_MS - nowMs))
        : RPM_WINDOW_MS;
    return {
      allowed: false,
      reason: "RPM",
      waitMs,
    };
  }

  // 4. TPM (Rolling 60s input-token window)
  if (config.maxTpm !== null) {
    if (safeEstimated > config.maxTpm) {
      return {
        allowed: false,
        reason: "TPM",
        waitMs: TPM_WINDOW_MS,
        exceedsWindowCapacity: true,
      };
    }
    const currentTpm = sumPartitionTpm(partition);
    if (currentTpm + safeEstimated > config.maxTpm) {
      const waitMs = computeTpmWaitMs(partition, safeEstimated, config.maxTpm, nowMs);
      return {
        allowed: false,
        reason: "TPM",
        waitMs,
      };
    }
  }

  return { allowed: true };
}

/**
 * Atomically checks and reserves RPM, RPD, and TPM budget for ONE outbound Gemini attempt.
 * Synchronous check + commit prevents concurrent requests from over-reserving capacity.
 */
export function tryReserveRateBudget(
  store: GeminiRateLimiterStore,
  partitionKey: string,
  config: QuotaConfig,
  estimatedInputTokens: number
): RateLimitReserveResult {
  const safeEstimated = normalizeEstimatedInputTokens(estimatedInputTokens);
  const availability = inspectRateLimitAvailability(
    store,
    partitionKey,
    config,
    safeEstimated
  );
  if (!availability.allowed) {
    return availability;
  }

  const nowMs = store.getNowMs();
  const partition = getOrCreatePartitionState(store, partitionKey);
  const reservedDayKey = partition.rpdDayKey;
  const entryId = Symbol("tpm-reservation");

  const tpmEntry: TpmWindowEntry = {
    id: entryId,
    timestampMs: nowMs,
    reservedTokens: safeEstimated,
    settled: false,
  };

  const partitionStats = ensurePartitionMetadataInPlace(store, partitionKey, partition);

  partition.rpmTimestamps.push(nowMs);
  partition.rpdCount += 1;
  partition.tpmEntries.push(tpmEntry);
  store.counters.estimatedInputTokens += safeEstimated;
  store.counters.tokenReservationCount = readSafeFiniteCounter(store.counters.tokenReservationCount) + 1;

  let dispatched = false;
  let finalized = false;

  const removeLastMatchingTimestamp = (arr: number[], target: number) => {
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i] === target) {
        arr.splice(i, 1);
        return;
      }
    }
  };

  const removeTpmEntry = () => {
    const idx = partition.tpmEntries.findIndex((e) => e.id === entryId);
    if (idx !== -1) {
      partition.tpmEntries.splice(idx, 1);
    }
  };

  const settleUsageAccounting = (usage?: UsageMetadata | null) => {
    const rawPrompt = usage?.promptTokenCount;
    const actualPrompt =
      typeof rawPrompt === "number" && Number.isFinite(rawPrompt) && rawPrompt >= 0
        ? Math.ceil(rawPrompt)
        : undefined;
    if (actualPrompt !== undefined) {
      tpmEntry.actualTokens = actualPrompt;
      store.counters.actualInputTokens += actualPrompt;
      store.counters.reconciliationCount = readSafeFiniteCounter(store.counters.reconciliationCount) + 1;
      partitionStats.reconciliationCount = readSafeFiniteCounter(partitionStats.reconciliationCount) + 1;
      store.counters.reconciledEstimatedInputTokens =
        readSafeFiniteCounter(store.counters.reconciledEstimatedInputTokens) + safeEstimated;
      const delta = actualPrompt - safeEstimated;
      if (delta > 0) {
        store.counters.positiveReconciliationCount =
          readSafeFiniteCounter(store.counters.positiveReconciliationCount) + 1;
      } else if (delta < 0) {
        store.counters.negativeReconciliationCount =
          readSafeFiniteCounter(store.counters.negativeReconciliationCount) + 1;
      } else {
        store.counters.exactReconciliationCount =
          readSafeFiniteCounter(store.counters.exactReconciliationCount) + 1;
      }
    } else {
      store.counters.missingUsageMetadataCount =
        readSafeFiniteCounter(store.counters.missingUsageMetadataCount) + 1;
    }
    tpmEntry.settled = true;
  };

  const reservation: RateLimitReservationHandle = {
    partitionKey,
    estimatedInputTokens: safeEstimated,
    get dispatched() {
      return dispatched;
    },
    markDispatched: () => {
      dispatched = true;
    },
    cancelBeforeDispatch: () => {
      if (finalized || dispatched) return;
      finalized = true;
      removeLastMatchingTimestamp(partition.rpmTimestamps, nowMs);
      if (partition.rpdDayKey === reservedDayKey) {
        partition.rpdCount = Math.max(0, partition.rpdCount - 1);
      }
      removeTpmEntry();
      store.counters.estimatedInputTokens = Math.max(
        0,
        store.counters.estimatedInputTokens - safeEstimated
      );
      store.counters.tokenReservationRollbackCount =
        readSafeFiniteCounter(store.counters.tokenReservationRollbackCount) + 1;
    },
    reconcileActual: (usage?: UsageMetadata | null) => {
      if (finalized) return;
      finalized = true;
      dispatched = true;
      settleUsageAccounting(usage);
    },
    reconcileFailure: (usage?: UsageMetadata | null) => {
      if (finalized) return;
      if (!dispatched) {
        reservation.cancelBeforeDispatch();
        return;
      }
      finalized = true;
      // Retain conservative reservedTokens until window expiry when outcome/usage is unknown.
      settleUsageAccounting(usage);
    },
  };

  return { allowed: true, reservation };
}

// -------------------------------------------------------------
// Reason-Specific Wait / Rejection & Global Adaptive Cooldown
// -------------------------------------------------------------

export function recordLocalRateLimitWait(
  store: GeminiRateLimiterStore,
  partitionKey: string,
  reason: LocalRateLimitReason,
  waitDurationMs: number,
  countLogicalWait: boolean
): void {
  const safeDurationMs =
    typeof waitDurationMs === "number" && Number.isFinite(waitDurationMs) && waitDurationMs >= 0
      ? Math.round(waitDurationMs)
      : 0;
  const partition = getOrCreatePartitionState(store, partitionKey);
  const stats = ensurePartitionMetadataInPlace(store, partitionKey, partition);

  if (countLogicalWait) {
    store.counters.rateLimitWaits = readSafeFiniteCounter(store.counters.rateLimitWaits) + 1;
  }

  if (reason === "RPM") {
    if (countLogicalWait) {
      store.counters.rpmWaits = readSafeFiniteCounter(store.counters.rpmWaits) + 1;
      stats.rpmWaits = readSafeFiniteCounter(stats.rpmWaits) + 1;
    }
    store.counters.rpmWaitTotalMs = readSafeFiniteCounter(store.counters.rpmWaitTotalMs) + safeDurationMs;
    stats.rpmWaitTotalMs = readSafeFiniteCounter(stats.rpmWaitTotalMs) + safeDurationMs;
  } else if (reason === "TPM") {
    if (countLogicalWait) {
      store.counters.tpmWaits = readSafeFiniteCounter(store.counters.tpmWaits) + 1;
      stats.tpmWaits = readSafeFiniteCounter(stats.tpmWaits) + 1;
    }
    store.counters.tpmWaitTotalMs = readSafeFiniteCounter(store.counters.tpmWaitTotalMs) + safeDurationMs;
    stats.tpmWaitTotalMs = readSafeFiniteCounter(stats.tpmWaitTotalMs) + safeDurationMs;
  } else if (reason === "COOLDOWN") {
    if (countLogicalWait) {
      store.counters.cooldownWaits = readSafeFiniteCounter(store.counters.cooldownWaits) + 1;
      stats.cooldownWaits = readSafeFiniteCounter(stats.cooldownWaits) + 1;
    }
    store.counters.cooldownWaitTotalMs =
      readSafeFiniteCounter(store.counters.cooldownWaitTotalMs) + safeDurationMs;
    stats.cooldownWaitTotalMs = readSafeFiniteCounter(stats.cooldownWaitTotalMs) + safeDurationMs;
  }
}

export function recordLocalRateLimitRejection(
  store: GeminiRateLimiterStore,
  partitionKey: string,
  reason: LocalRateLimitReason
): void {
  const partition = getOrCreatePartitionState(store, partitionKey);
  const stats = ensurePartitionMetadataInPlace(store, partitionKey, partition);

  store.counters.localRateLimitRejections =
    readSafeFiniteCounter(store.counters.localRateLimitRejections) + 1;

  if (reason === "RPM") {
    store.counters.rpmRejections = readSafeFiniteCounter(store.counters.rpmRejections) + 1;
    stats.rpmRejections = readSafeFiniteCounter(stats.rpmRejections) + 1;
  } else if (reason === "TPM") {
    store.counters.tpmRejections = readSafeFiniteCounter(store.counters.tpmRejections) + 1;
    stats.tpmRejections = readSafeFiniteCounter(stats.tpmRejections) + 1;
  } else if (reason === "RPD") {
    store.counters.rpdRejections = readSafeFiniteCounter(store.counters.rpdRejections) + 1;
    stats.rpdRejections = readSafeFiniteCounter(stats.rpdRejections) + 1;
  } else if (reason === "COOLDOWN") {
    store.counters.cooldownRejections = readSafeFiniteCounter(store.counters.cooldownRejections) + 1;
    stats.cooldownRejections = readSafeFiniteCounter(stats.cooldownRejections) + 1;
  }
}

export interface CooldownRecordResult {
  durationMs: number;
  action: "activated" | "extended" | "unchanged";
}

export function recordTransientRateLimitCooldownWithMeta(
  store: GeminiRateLimiterStore,
  partitionKey: string,
  providerRetryAfterMs?: number
): CooldownRecordResult {
  const nowMs = store.getNowMs();
  const partition = getOrCreatePartitionState(store, partitionKey);
  const stats = ensurePartitionMetadataInPlace(store, partitionKey, partition);
  const wasActive = partition.cooldownUntilMs > nowMs;
  partition.consecutiveTransient429s += 1;

  let cooldownDurationMs: number;
  if (
    providerRetryAfterMs !== undefined &&
    Number.isFinite(providerRetryAfterMs) &&
    providerRetryAfterMs > 0
  ) {
    cooldownDurationMs = Math.ceil(providerRetryAfterMs);
  } else {
    cooldownDurationMs = Math.min(
      MAX_ADAPTIVE_COOLDOWN_MS,
      ADAPTIVE_COOLDOWN_BASE_MS * Math.pow(2, Math.max(0, partition.consecutiveTransient429s - 1))
    );
  }

  const candidateUntil = nowMs + cooldownDurationMs;
  if (candidateUntil > partition.cooldownUntilMs) {
    partition.cooldownUntilMs = candidateUntil;
    if (!wasActive) {
      store.counters.cooldownActivations =
        readSafeFiniteCounter(store.counters.cooldownActivations) + 1;
      stats.cooldownActivations = readSafeFiniteCounter(stats.cooldownActivations) + 1;
      return { durationMs: cooldownDurationMs, action: "activated" };
    }
    store.counters.cooldownExtensions =
      readSafeFiniteCounter(store.counters.cooldownExtensions) + 1;
    stats.cooldownExtensions = readSafeFiniteCounter(stats.cooldownExtensions) + 1;
    return { durationMs: cooldownDurationMs, action: "extended" };
  }
  return {
    durationMs: Math.max(0, Math.ceil(partition.cooldownUntilMs - nowMs)),
    action: "unchanged",
  };
}

export function recordTransientRateLimitCooldown(
  store: GeminiRateLimiterStore,
  partitionKey: string,
  providerRetryAfterMs?: number
): number {
  return recordTransientRateLimitCooldownWithMeta(store, partitionKey, providerRetryAfterMs)
    .durationMs;
}

export function recordPartitionOutboundSuccess(
  store: GeminiRateLimiterStore,
  partitionKey: string
): void {
  const nowMs = store.getNowMs();
  const partition = store.partitions.get(partitionKey);
  if (!partition) return;
  partition.lastAccessMs = nowMs;
  partition.consecutiveTransient429s = 0;
}

interface PurePartitionMetrics {
  currentRpm: number;
  currentTpm: number;
  dailyRequests: number;
  activeTokenReservations: number;
  outstandingReservationCount: number;
  cooldownRemainingMs: number;
  consecutiveTransient429s: number;
}

/**
 * Pure read-only aggregation over a partition's rolling windows.
 * Never mutates rpmTimestamps, tpmEntries, rpdDayKey/rpdCount, or cooldownUntilMs.
 */
function computePartitionMetricsReadOnly(
  partition: QuotaPartitionState | undefined,
  nowMs: number,
  currentDayKey: string
): PurePartitionMetrics {
  if (!partition) {
    return {
      currentRpm: 0,
      currentTpm: 0,
      dailyRequests: 0,
      activeTokenReservations: 0,
      outstandingReservationCount: 0,
      cooldownRemainingMs: 0,
      consecutiveTransient429s: 0,
    };
  }

  const rpmCutoff = nowMs - RPM_WINDOW_MS;
  let currentRpm = 0;
  for (const ts of partition.rpmTimestamps) {
    if (ts > rpmCutoff) {
      currentRpm += 1;
    }
  }

  const tpmCutoff = nowMs - TPM_WINDOW_MS;
  let currentTpm = 0;
  let activeTokenReservations = 0;
  let outstandingReservationCount = 0;
  for (const entry of partition.tpmEntries) {
    if (entry.timestampMs > tpmCutoff) {
      currentTpm += getEffectiveEntryTokens(entry);
      if (!entry.settled) {
        activeTokenReservations += entry.reservedTokens;
        outstandingReservationCount += 1;
      }
    }
  }

  const dailyRequests = partition.rpdDayKey === currentDayKey ? partition.rpdCount : 0;
  const cooldownRemainingMs =
    partition.cooldownUntilMs > nowMs ? Math.ceil(partition.cooldownUntilMs - nowMs) : 0;

  return {
    currentRpm,
    currentTpm,
    dailyRequests,
    activeTokenReservations,
    outstandingReservationCount,
    cooldownRemainingMs,
    consecutiveTransient429s: partition.consecutiveTransient429s,
  };
}

/**
 * Strictly non-mutating point-in-time snapshot of rate-limiter state.
 * Accepts null/undefined store when the global runtime singleton has not yet been initialized.
 */
export function peekRateLimiterDiagnostics(
  store: GeminiRateLimiterStore | null | undefined,
  apiKeyFingerprint: string,
  model: string
): ReadOnlyRateLimiterDiagnostics {
  const config = readQuotaConfigSafe();
  const partitionId = resolveQuotaPartition(
    apiKeyFingerprint,
    model,
    config?.projectPartitionId ?? null
  );
  const nowMs = store && typeof store.getNowMs === "function" ? store.getNowMs() : performance.now();
  const wallClockMs = store ? getStoreWallClockMs(store) : Date.now();
  const safeWallClockMs = resolveSafeWallClockMs(wallClockMs);
  const currentDayKey = getPacificDayKey(safeWallClockMs);
  const existing = store ? store.partitions.get(partitionId.key) : undefined;
  const metrics = computePartitionMetricsReadOnly(existing, nowMs, currentDayKey);

  const rpmLimit = config?.maxRpm ?? null;
  const tpmLimit = config?.maxTpm ?? null;
  const rpdLimit = config?.maxRpd ?? null;
  const configuredMaxRetries = config?.maxRetries ?? null;
  const effectiveMaxRetries = config !== null ? (configuredMaxRetries ?? DEFAULT_MAX_RETRIES) : null;

  const counters = store?.counters;
  const estimatedInputTokensTotal = readSafeFiniteCounter(counters?.reconciledEstimatedInputTokens);
  const allReservedEstimatedInputTokens = readSafeFiniteCounter(counters?.estimatedInputTokens);
  const actualPromptTokensTotal = readSafeFiniteCounter(counters?.actualInputTokens);

  // Pure non-mutating per-partition diagnostics using strictly safe opaque ordinal labels.
  const partitions: ReadOnlyQuotaPartitionDiagnostics[] = [];
  if (store && store.partitions instanceof Map) {
    let fallbackIdx = 1;
    store.partitions.forEach((p, rawKey) => {
      const pMetrics = computePartitionMetricsReadOnly(p, nowMs, currentDayKey);
      const parsedMeta = parseSafePartitionMetaFromKey(rawKey);
      const scope: QuotaPartitionScope =
        p.scope === "project" || p.scope === "api_key_fallback" ? p.scope : parsedMeta.scope;
      const safeModel =
        typeof p.model === "string" && p.model ? sanitizeSafeModelLabel(p.model) : parsedMeta.model;
      const safeLabel =
        typeof p.safeLabel === "string" && p.safeLabel
          ? p.safeLabel
          : `${scope}:#p${fallbackIdx}/${safeModel}`;
      fallbackIdx += 1;
      const st = p.stats;
      partitions.push({
        safeLabel,
        scope,
        model: safeModel,
        currentRpm: pMetrics.currentRpm,
        currentTpm: pMetrics.currentTpm,
        dailyRequests: pMetrics.dailyRequests,
        rpdDayKey: currentDayKey,
        activeTokenReservations: pMetrics.activeTokenReservations,
        outstandingReservationCount: pMetrics.outstandingReservationCount,
        cooldownActive: pMetrics.cooldownRemainingMs > 0,
        cooldownRemainingMs: pMetrics.cooldownRemainingMs,
        consecutiveTransient429s: pMetrics.consecutiveTransient429s,
        rpmWaits: readSafeFiniteCounter(st?.rpmWaits),
        rpmWaitTotalMs: readSafeFiniteCounter(st?.rpmWaitTotalMs),
        rpmRejections: readSafeFiniteCounter(st?.rpmRejections),
        tpmWaits: readSafeFiniteCounter(st?.tpmWaits),
        tpmWaitTotalMs: readSafeFiniteCounter(st?.tpmWaitTotalMs),
        tpmRejections: readSafeFiniteCounter(st?.tpmRejections),
        rpdRejections: readSafeFiniteCounter(st?.rpdRejections),
        cooldownActivations: readSafeFiniteCounter(st?.cooldownActivations),
        cooldownExtensions: readSafeFiniteCounter(st?.cooldownExtensions),
        cooldownRejections: readSafeFiniteCounter(st?.cooldownRejections),
        cooldownWaits: readSafeFiniteCounter(st?.cooldownWaits),
        cooldownWaitTotalMs: readSafeFiniteCounter(st?.cooldownWaitTotalMs),
        reconciliationCount: readSafeFiniteCounter(st?.reconciliationCount),
      });
    });
    partitions.sort((a, b) => a.safeLabel.localeCompare(b.safeLabel));
  }

  return {
    capturedAtIso: new Date(safeWallClockMs).toISOString(),
    processLocalOnly: true,
    currentModel: partitionId.model,
    currentRpdDayKey: currentDayKey,
    msUntilRpdReset: msUntilNextPacificMidnight(safeWallClockMs),
    configValid: config !== null,
    partitionScope: partitionId.scope,
    partitionCount: store ? store.partitions.size : 0,
    rpdWindowMode: "pacific_calendar_day_process_local",
    rpmConfigured: rpmLimit !== null,
    rpmLimit,
    currentRpm: metrics.currentRpm,
    rpmRemaining: rpmLimit !== null ? Math.max(0, rpmLimit - metrics.currentRpm) : null,
    tpmConfigured: tpmLimit !== null,
    tpmLimit,
    currentTpm: metrics.currentTpm,
    tpmRemaining: tpmLimit !== null ? Math.max(0, tpmLimit - metrics.currentTpm) : null,
    rpdConfigured: rpdLimit !== null,
    rpdLimit,
    dailyRequests: metrics.dailyRequests,
    rpdRemaining: rpdLimit !== null ? Math.max(0, rpdLimit - metrics.dailyRequests) : null,
    activeTokenReservations: metrics.activeTokenReservations,
    outstandingReservationCount: metrics.outstandingReservationCount,
    rateLimitWaits: readSafeFiniteCounter(counters?.rateLimitWaits),
    localRateLimitRejections: readSafeFiniteCounter(counters?.localRateLimitRejections),
    estimatedInputTokens: allReservedEstimatedInputTokens,
    actualInputTokens: actualPromptTokensTotal,
    consecutiveTransient429s: metrics.consecutiveTransient429s,
    cooldownActive: metrics.cooldownRemainingMs > 0,
    cooldownRemainingMs: metrics.cooldownRemainingMs,
    cooldownExpiresAtIso:
      metrics.cooldownRemainingMs > 0
        ? new Date(resolveSafeWallClockMs(safeWallClockMs + metrics.cooldownRemainingMs)).toISOString()
        : null,
    maxRetriesConfigured: config !== null && configuredMaxRetries !== null,
    configuredMaxRetries,
    effectiveMaxRetries,
    rpmWaits: readSafeFiniteCounter(counters?.rpmWaits),
    rpmWaitTotalMs: readSafeFiniteCounter(counters?.rpmWaitTotalMs),
    rpmRejections: readSafeFiniteCounter(counters?.rpmRejections),
    tpmWaits: readSafeFiniteCounter(counters?.tpmWaits),
    tpmWaitTotalMs: readSafeFiniteCounter(counters?.tpmWaitTotalMs),
    tpmRejections: readSafeFiniteCounter(counters?.tpmRejections),
    rpdRejections: readSafeFiniteCounter(counters?.rpdRejections),
    cooldownActivations: readSafeFiniteCounter(counters?.cooldownActivations),
    cooldownExtensions: readSafeFiniteCounter(counters?.cooldownExtensions),
    cooldownRejections: readSafeFiniteCounter(counters?.cooldownRejections),
    cooldownWaits: readSafeFiniteCounter(counters?.cooldownWaits),
    cooldownWaitTotalMs: readSafeFiniteCounter(counters?.cooldownWaitTotalMs),
    tokenReconciliation: {
      estimatedInputTokensTotal,
      allReservedEstimatedInputTokens,
      actualPromptTokensTotal,
      reconciledTokenDelta: actualPromptTokensTotal - estimatedInputTokensTotal,
      reconciliationCount: readSafeFiniteCounter(counters?.reconciliationCount),
      positiveReconciliationCount: readSafeFiniteCounter(counters?.positiveReconciliationCount),
      negativeReconciliationCount: readSafeFiniteCounter(counters?.negativeReconciliationCount),
      exactReconciliationCount: readSafeFiniteCounter(counters?.exactReconciliationCount),
      missingUsageMetadataCount: readSafeFiniteCounter(counters?.missingUsageMetadataCount),
      tokenReservationCount: readSafeFiniteCounter(counters?.tokenReservationCount),
      tokenReservationRollbackCount: readSafeFiniteCounter(counters?.tokenReservationRollbackCount),
      activeTokenReservations: metrics.activeTokenReservations,
      outstandingReservationCount: metrics.outstandingReservationCount,
      accountingNote:
        "Process-local observation only; estimatedInputTokensTotal is local heuristic and actualPromptTokensTotal is provider-reported promptTokenCount across finalized reconciled reservations.",
    },
    partitions,
  };
}

export function getRateLimiterTelemetrySnapshot(
  store: GeminiRateLimiterStore,
  apiKeyFingerprint: string,
  model: string
): GeminiRateLimiterTelemetry {
  const diag = peekRateLimiterDiagnostics(store, apiKeyFingerprint, model);
  return {
    configValid: diag.configValid,
    partitionScope: diag.partitionScope,
    rpdWindowMode: diag.rpdWindowMode,
    rpmConfigured: diag.rpmConfigured,
    rpmLimit: diag.rpmLimit,
    currentRpm: diag.currentRpm,
    rpmRemaining: diag.rpmRemaining,
    tpmConfigured: diag.tpmConfigured,
    tpmLimit: diag.tpmLimit,
    currentTpm: diag.currentTpm,
    tpmRemaining: diag.tpmRemaining,
    rpdConfigured: diag.rpdConfigured,
    rpdLimit: diag.rpdLimit,
    dailyRequests: diag.dailyRequests,
    rpdRemaining: diag.rpdRemaining,
    activeTokenReservations: diag.activeTokenReservations,
    rateLimitWaits: diag.rateLimitWaits,
    localRateLimitRejections: diag.localRateLimitRejections,
    estimatedInputTokens: diag.estimatedInputTokens,
    actualInputTokens: diag.actualInputTokens,
    cooldownActive: diag.cooldownActive,
    cooldownRemainingMs: diag.cooldownRemainingMs,
  };
}
