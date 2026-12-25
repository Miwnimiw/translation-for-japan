// Server-only process-local Per-IP sliding-window rate limiter for public web deployments.
// Disabled by default when running locally / on Electron Desktop App unless explicitly enabled
// via `KOTOBA_IP_RATE_LIMIT_ENABLED=true` or implicitly enabled by setting `KOTOBA_WEB_ACCESS_TOKEN`.

export type IpRateLimitScope = "translate" | "ocr" | "status";

export const DEFAULT_IP_RATE_LIMIT_WINDOW_MS = 60 * 1000;
export const DEFAULT_IP_RATE_LIMITS: Readonly<Record<IpRateLimitScope, number>> = {
  translate: 30,
  ocr: 15,
  status: 30,
};
export const MAX_IP_RATE_LIMIT_BUCKETS = 2000;

export interface IpRateLimitConfig {
  enabled: boolean;
  trustProxy: boolean;
  windowMs: number;
  limits: Record<IpRateLimitScope, number>;
}

interface IpBucketEntry {
  timestamps: number[];
  lastAccessMs: number;
}

export interface IpRateLimiterStore {
  buckets: Map<string, IpBucketEntry>;
  getNowMs: () => number;
}

export type IpRateLimitResult =
  | {
      allowed: true;
      enabled: false;
    }
  | {
      allowed: true;
      enabled: true;
      scope: IpRateLimitScope;
      ip: string;
      limit: number;
      remaining: number;
      resetAtMs: number;
    }
  | {
      allowed: false;
      enabled: true;
      scope: IpRateLimitScope;
      ip: string;
      limit: number;
      remaining: 0;
      retryAfterSeconds: number;
      resetAtMs: number;
      code: "IP_RATE_LIMITED";
      message: string;
    };

export interface IpRateLimitRequestLike {
  headers?: {
    get(name: string): string | null;
  } | null;
  ip?: string | null;
}

declare global {
  // eslint-disable-next-line no-var
  var __kotobaIpRateLimiterState: IpRateLimiterStore | undefined;
}

function parsePositiveIntOrDefault(raw: string | undefined, fallback: number): number {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseOptionalBoolean(raw: string | undefined): boolean | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") {
    return false;
  }
  return null;
}

export function readIpRateLimitConfig(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {}
): IpRateLimitConfig {
  const explicitEnabled = parseOptionalBoolean(env.KOTOBA_IP_RATE_LIMIT_ENABLED);
  const hasWebAccessToken =
    typeof env.KOTOBA_WEB_ACCESS_TOKEN === "string" &&
    env.KOTOBA_WEB_ACCESS_TOKEN.trim().length > 0;
  const enabled = explicitEnabled !== null ? explicitEnabled : hasWebAccessToken;

  const explicitTrustProxy = parseOptionalBoolean(env.KOTOBA_TRUST_PROXY);
  const trustProxy = explicitTrustProxy !== null ? explicitTrustProxy : true;

  return {
    enabled,
    trustProxy,
    windowMs: parsePositiveIntOrDefault(
      env.KOTOBA_IP_RATE_LIMIT_WINDOW_MS,
      DEFAULT_IP_RATE_LIMIT_WINDOW_MS
    ),
    limits: {
      translate: parsePositiveIntOrDefault(
        env.KOTOBA_IP_RATE_LIMIT_TRANSLATE_MAX,
        DEFAULT_IP_RATE_LIMITS.translate
      ),
      ocr: parsePositiveIntOrDefault(
        env.KOTOBA_IP_RATE_LIMIT_OCR_MAX,
        DEFAULT_IP_RATE_LIMITS.ocr
      ),
      status: parsePositiveIntOrDefault(
        env.KOTOBA_IP_RATE_LIMIT_STATUS_MAX,
        DEFAULT_IP_RATE_LIMITS.status
      ),
    },
  };
}

function sanitizeIpValue(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^\[|\]$/g, "");
  if (!cleaned) return null;
  // Reject control characters and cap length so attacker headers cannot bloat Map keys.
  if (/[\x00-\x1f\x7f\s]/.test(cleaned)) return null;
  return cleaned.slice(0, 64);
}

export function extractClientIp(
  req: IpRateLimitRequestLike | null | undefined,
  trustProxy = true
): string {
  const headers = req?.headers;
  if (trustProxy && headers && typeof headers.get === "function") {
    const cfIp = sanitizeIpValue(headers.get("cf-connecting-ip"));
    if (cfIp) return cfIp;

    const realIp = sanitizeIpValue(headers.get("x-real-ip"));
    if (realIp) return realIp;

    const forwardedFor = headers.get("x-forwarded-for");
    if (typeof forwardedFor === "string" && forwardedFor.trim().length > 0) {
      const firstHop = forwardedFor.split(",")[0];
      const parsedHop = sanitizeIpValue(firstHop);
      if (parsedHop) return parsedHop;
    }
  }

  const directIp = sanitizeIpValue(req?.ip);
  if (directIp) return directIp;

  return "unknown";
}

export function createIpRateLimiterStore(getNowMs: () => number = () => Date.now()): IpRateLimiterStore {
  return {
    buckets: new Map<string, IpBucketEntry>(),
    getNowMs,
  };
}

export function getIpRateLimiterStore(): IpRateLimiterStore {
  if (!globalThis.__kotobaIpRateLimiterState) {
    globalThis.__kotobaIpRateLimiterState = createIpRateLimiterStore();
  }
  return globalThis.__kotobaIpRateLimiterState;
}

export function resetIpRateLimiterStore(): void {
  globalThis.__kotobaIpRateLimiterState = createIpRateLimiterStore();
}

function evictBucketsIfNeeded(store: IpRateLimiterStore, nowMs: number, windowMs: number): void {
  if (store.buckets.size < MAX_IP_RATE_LIMIT_BUCKETS) return;
  const cutoff = nowMs - windowMs;

  // First pass: remove buckets whose timestamps have completely expired.
  store.buckets.forEach((entry, key) => {
    while (entry.timestamps.length > 0 && entry.timestamps[0] <= cutoff) {
      entry.timestamps.shift();
    }
    if (entry.timestamps.length === 0) {
      store.buckets.delete(key);
    }
  });

  if (store.buckets.size < MAX_IP_RATE_LIMIT_BUCKETS) return;

  // Fallback pass: evict the oldest-accessed bucket to enforce hard memory ceiling.
  let oldestKey: string | undefined;
  let oldestAccess = Infinity;
  store.buckets.forEach((entry, key) => {
    if (entry.lastAccessMs < oldestAccess) {
      oldestAccess = entry.lastAccessMs;
      oldestKey = key;
    }
  });
  if (oldestKey !== undefined) {
    store.buckets.delete(oldestKey);
  }
}

export function checkIpRateLimit(
  req: IpRateLimitRequestLike | null | undefined,
  scope: IpRateLimitScope,
  options?: {
    store?: IpRateLimiterStore;
    config?: IpRateLimitConfig;
    env?: Record<string, string | undefined>;
  }
): IpRateLimitResult {
  const config = options?.config ?? readIpRateLimitConfig(options?.env);
  if (!config.enabled) {
    return { allowed: true, enabled: false };
  }

  const store = options?.store ?? getIpRateLimiterStore();
  const nowMs = store.getNowMs();
  const ip = extractClientIp(req, config.trustProxy);
  const limit = config.limits[scope];
  const windowMs = config.windowMs;
  const key = `${scope}:${ip}`;

  let bucket = store.buckets.get(key);
  if (!bucket) {
    evictBucketsIfNeeded(store, nowMs, windowMs);
    bucket = { timestamps: [], lastAccessMs: nowMs };
    store.buckets.set(key, bucket);
  }

  const cutoff = nowMs - windowMs;
  while (bucket.timestamps.length > 0 && bucket.timestamps[0] <= cutoff) {
    bucket.timestamps.shift();
  }
  bucket.lastAccessMs = nowMs;

  if (bucket.timestamps.length >= limit) {
    const oldest = bucket.timestamps[0] ?? nowMs;
    const resetAtMs = oldest + windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
    return {
      allowed: false,
      enabled: true,
      scope,
      ip,
      limit,
      remaining: 0,
      retryAfterSeconds,
      resetAtMs,
      code: "IP_RATE_LIMITED",
      message: "คุณส่งคำขอถี่เกินกำหนด กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
    };
  }

  bucket.timestamps.push(nowMs);
  const oldest = bucket.timestamps[0] ?? nowMs;
  return {
    allowed: true,
    enabled: true,
    scope,
    ip,
    limit,
    remaining: Math.max(0, limit - bucket.timestamps.length),
    resetAtMs: oldest + windowMs,
  };
}

export function buildIpRateLimitHeaders(
  result: Extract<IpRateLimitResult, { allowed: false }>
): Record<string, string> {
  return {
    "Retry-After": String(result.retryAfterSeconds),
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": "0",
    "X-RateLimit-Reset": String(Math.ceil(result.resetAtMs / 1000)),
  };
}
