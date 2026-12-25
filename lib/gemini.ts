// Server-only facade re-exporting modular Gemini internals under lib/gemini/*.
// Preserves 100% backward compatibility for all existing `@/lib/gemini` imports.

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

export * from "./gemini/errors";
export * from "./gemini/runtime";
export * from "./gemini/client";
export * from "./gemini/tasks";
