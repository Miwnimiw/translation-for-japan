import * as fs from "fs";
import * as path from "path";
import {
  DEFAULT_MAX_HAMMING_DISTANCE,
  areDimensionsCompatible,
  hammingDistanceHex64,
} from "./image-hash";

export const OCR_CACHE_VERSION = 1;
export const OCR_CACHE_MAX_ENTRIES = 200;
export const OCR_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface OcrCacheEntry {
  sha256: string;
  dHash: string;
  width: number;
  height: number;
  text: string;
  engine: "windows" | "gemini";
  createdAt: number;
  lastHitAt: number;
}

export interface OcrCacheLookupQuery {
  sha256?: string;
  dHash?: string;
  width: number;
  height: number;
}

export interface OcrCacheLookupHit {
  entry: OcrCacheEntry;
  matchType: "exact" | "perceptual";
  hammingDistance: number;
}

export interface PersistentOcrCache {
  lookup: (query: OcrCacheLookupQuery) => OcrCacheLookupHit | null;
  store: (entry: Omit<OcrCacheEntry, "createdAt" | "lastHitAt">) => void;
  clear: () => void;
  size: () => number;
  getEntries: () => OcrCacheEntry[];
}

interface PersistedOcrCacheFile {
  version: number;
  entries: OcrCacheEntry[];
}

function isValidEntry(raw: unknown): raw is OcrCacheEntry {
  if (typeof raw !== "object" || raw === null) return false;
  const e = raw as Partial<OcrCacheEntry>;
  return (
    typeof e.sha256 === "string" &&
    typeof e.dHash === "string" &&
    typeof e.width === "number" &&
    Number.isFinite(e.width) &&
    e.width > 0 &&
    typeof e.height === "number" &&
    Number.isFinite(e.height) &&
    e.height > 0 &&
    typeof e.text === "string" &&
    e.text.trim().length > 0 &&
    (e.engine === "windows" || e.engine === "gemini") &&
    typeof e.createdAt === "number" &&
    Number.isFinite(e.createdAt) &&
    typeof e.lastHitAt === "number" &&
    Number.isFinite(e.lastHitAt)
  );
}

export function createPersistentOcrCache(options?: {
  filePath?: string;
  maxEntries?: number;
  ttlMs?: number;
  maxHammingDistance?: number;
  now?: () => number;
}): PersistentOcrCache {
  const filePath = options?.filePath;
  const maxEntries = options?.maxEntries ?? OCR_CACHE_MAX_ENTRIES;
  const ttlMs = options?.ttlMs ?? OCR_CACHE_TTL_MS;
  const maxHammingDistance = options?.maxHammingDistance ?? DEFAULT_MAX_HAMMING_DISTANCE;
  const now = options?.now ?? (() => Date.now());

  let entries: OcrCacheEntry[] = [];

  function pruneExpired(): boolean {
    const cutoff = now() - ttlMs;
    const before = entries.length;
    entries = entries.filter((e) => e.createdAt >= cutoff);
    return entries.length !== before;
  }

  function persist(): void {
    if (!filePath) return;
    try {
      const dir = path.dirname(filePath);
      fs.mkdirSync(dir, { recursive: true });
      const payload: PersistedOcrCacheFile = {
        version: OCR_CACHE_VERSION,
        entries,
      };
      const tmpPath = `${filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), "utf-8");
      try {
        fs.renameSync(tmpPath, filePath);
      } catch {
        fs.writeFileSync(filePath, JSON.stringify(payload), "utf-8");
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      }
    } catch {
      // Never break OCR flow on disk write errors.
    }
  }

  function loadFromDisk(): void {
    if (!filePath) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = fs.readFileSync(filePath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<PersistedOcrCacheFile>;
      if (parsed?.version !== OCR_CACHE_VERSION || !Array.isArray(parsed.entries)) return;
      entries = parsed.entries.filter(isValidEntry).slice(0, maxEntries);
      pruneExpired();
    } catch {
      entries = [];
    }
  }

  loadFromDisk();

  function lookup(query: OcrCacheLookupQuery): OcrCacheLookupHit | null {
    const pruned = pruneExpired();

    // 1. Exact SHA-256 match
    if (query.sha256) {
      const exactIdx = entries.findIndex((e) => e.sha256 === query.sha256);
      if (exactIdx >= 0) {
        const hit = entries[exactIdx];
        const updated: OcrCacheEntry = { ...hit, lastHitAt: now() };
        entries = [updated, ...entries.filter((_, i) => i !== exactIdx)];
        persist();
        return { entry: updated, matchType: "exact", hammingDistance: 0 };
      }
    }

    // 2. Perceptual 64-bit dHash match with strict Hamming distance & aspect-ratio guard
    if (query.dHash && /^[0-9a-f]{16}$/i.test(query.dHash)) {
      let bestIdx = -1;
      let bestDist = maxHammingDistance + 1;
      let bestLastHit = -1;

      for (let i = 0; i < entries.length; i++) {
        const candidate = entries[i];
        if (!areDimensionsCompatible(query.width, query.height, candidate.width, candidate.height)) {
          continue;
        }
        const dist = hammingDistanceHex64(query.dHash, candidate.dHash);
        if (
          dist <= maxHammingDistance &&
          (dist < bestDist || (dist === bestDist && candidate.lastHitAt > bestLastHit))
        ) {
          bestIdx = i;
          bestDist = dist;
          bestLastHit = candidate.lastHitAt;
        }
      }

      if (bestIdx >= 0) {
        const hit = entries[bestIdx];
        const updated: OcrCacheEntry = { ...hit, lastHitAt: now() };
        entries = [updated, ...entries.filter((_, i) => i !== bestIdx)];
        persist();
        return { entry: updated, matchType: "perceptual", hammingDistance: bestDist };
      }
    }

    if (pruned) persist();
    return null;
  }

  function store(input: Omit<OcrCacheEntry, "createdAt" | "lastHitAt">): void {
    const trimmed = input.text.trim();
    if (!trimmed) return;
    if (input.width <= 0 || input.height <= 0) return;

    pruneExpired();
    const ts = now();
    const nextEntry: OcrCacheEntry = {
      sha256: input.sha256,
      dHash: input.dHash,
      width: input.width,
      height: input.height,
      text: trimmed,
      engine: input.engine,
      createdAt: ts,
      lastHitAt: ts,
    };

    const deduped = entries.filter((e) => {
      if (input.sha256 && e.sha256 === input.sha256) return false;
      if (
        input.dHash &&
        e.dHash === input.dHash &&
        areDimensionsCompatible(input.width, input.height, e.width, e.height)
      ) {
        return false;
      }
      return true;
    });

    entries = [nextEntry, ...deduped].slice(0, maxEntries);
    persist();
  }

  function clear(): void {
    entries = [];
    persist();
  }

  return {
    lookup,
    store,
    clear,
    size: () => entries.length,
    getEntries: () => entries.map((e) => ({ ...e })),
  };
}
