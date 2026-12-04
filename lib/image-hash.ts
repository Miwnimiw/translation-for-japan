"use client";

const BROWSER_OCR_CACHE_KEY = "kotoba.browserOcrCache.v1";
const BROWSER_OCR_CACHE_MAX_ENTRIES = 100;
const BROWSER_OCR_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DHASH_W = 9;
const DHASH_H = 8;
const MAX_HAMMING_DISTANCE = 3;
const MAX_ASPECT_RATIO_DIFF = 0.12;
const MAX_DIMENSION_DIFF_RATIO = 0.15;
const BLANK_VARIANCE_THRESHOLD = 4.0;

export interface BrowserImageFingerprint {
  dHash: string;
  width: number;
  height: number;
  luminanceVariance: number;
  isLikelyBlank: boolean;
}

interface BrowserOcrCacheEntry {
  dHash: string;
  width: number;
  height: number;
  text: string;
  createdAt: number;
  lastHitAt: number;
}

function hammingDistanceHex64(hashA: string, hashB: string): number {
  if (!/^[0-9a-f]{16}$/i.test(hashA) || !/^[0-9a-f]{16}$/i.test(hashB)) return 64;
  let xor = BigInt(`0x${hashA}`) ^ BigInt(`0x${hashB}`);
  let dist = 0;
  const zero = BigInt(0);
  const one = BigInt(1);
  while (xor > zero) {
    xor &= xor - one;
    dist += 1;
  }
  return dist;
}

function areDimensionsCompatible(w1: number, h1: number, w2: number, h2: number): boolean {
  if (w1 <= 0 || h1 <= 0 || w2 <= 0 || h2 <= 0) return false;
  const r1 = w1 / h1;
  const r2 = w2 / h2;
  if (Math.abs(r1 - r2) / Math.max(r1, r2) > MAX_ASPECT_RATIO_DIFF) return false;
  return (
    Math.abs(w1 - w2) / Math.max(w1, w2) <= MAX_DIMENSION_DIFF_RATIO &&
    Math.abs(h1 - h2) / Math.max(h1, h2) <= MAX_DIMENSION_DIFF_RATIO
  );
}

function computeDHashFromRgba(pixels: Uint8ClampedArray): {
  dHash: string;
  luminanceVariance: number;
  isLikelyBlank: boolean;
} {
  const count = DHASH_W * DHASH_H;
  const luma = new Float64Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const y = 0.299 * pixels[o] + 0.587 * pixels[o + 1] + 0.114 * pixels[o + 2];
    luma[i] = y;
    sum += y;
  }
  const mean = sum / count;
  let sqDiff = 0;
  for (let i = 0; i < count; i++) {
    const d = luma[i] - mean;
    sqDiff += d * d;
  }
  const luminanceVariance = sqDiff / count;

  let hash = BigInt(0);
  let bit = BigInt(0);
  for (let row = 0; row < DHASH_H; row++) {
    const rowOff = row * DHASH_W;
    for (let col = 0; col < DHASH_W - 1; col++) {
      if (luma[rowOff + col] > luma[rowOff + col + 1]) {
        hash |= BigInt(1) << bit;
      }
      bit += BigInt(1);
    }
  }

  return {
    dHash: hash.toString(16).padStart(16, "0"),
    luminanceVariance,
    isLikelyBlank: luminanceVariance < BLANK_VARIANCE_THRESHOLD,
  };
}

export function computeCanvasFingerprint(
  sourceCanvas: HTMLCanvasElement
): BrowserImageFingerprint | null {
  if (typeof document === "undefined") return null;
  if (sourceCanvas.width <= 0 || sourceCanvas.height <= 0) return null;
  const small = document.createElement("canvas");
  small.width = DHASH_W;
  small.height = DHASH_H;
  const ctx = small.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(sourceCanvas, 0, 0, DHASH_W, DHASH_H);
  const data = ctx.getImageData(0, 0, DHASH_W, DHASH_H).data;
  const metrics = computeDHashFromRgba(data);
  small.width = 0;
  small.height = 0;
  return {
    ...metrics,
    width: sourceCanvas.width,
    height: sourceCanvas.height,
  };
}

export async function computeBlobFingerprint(
  blob: Blob
): Promise<BrowserImageFingerprint | null> {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode image for fingerprint"));
      el.src = url;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) return null;

    const small = document.createElement("canvas");
    small.width = DHASH_W;
    small.height = DHASH_H;
    const ctx = small.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, DHASH_W, DHASH_H);
    const data = ctx.getImageData(0, 0, DHASH_W, DHASH_H).data;
    const metrics = computeDHashFromRgba(data);
    small.width = 0;
    small.height = 0;
    return {
      ...metrics,
      width,
      height,
    };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function readBrowserOcrCache(): BrowserOcrCacheEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(BROWSER_OCR_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - BROWSER_OCR_CACHE_TTL_MS;
    return parsed.filter(
      (e): e is BrowserOcrCacheEntry =>
        Boolean(e) &&
        typeof e.dHash === "string" &&
        typeof e.width === "number" &&
        typeof e.height === "number" &&
        typeof e.text === "string" &&
        e.text.trim().length > 0 &&
        typeof e.createdAt === "number" &&
        e.createdAt >= cutoff
    );
  } catch {
    return [];
  }
}

function writeBrowserOcrCache(entries: BrowserOcrCacheEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(BROWSER_OCR_CACHE_KEY, JSON.stringify(entries));
  } catch {
    // ignore quota errors
  }
}

export function findCachedBrowserOcr(
  fingerprint: BrowserImageFingerprint
): { text: string; matchType: "exact" | "perceptual" } | null {
  const entries = readBrowserOcrCache();
  let bestIdx = -1;
  let bestDist = MAX_HAMMING_DISTANCE + 1;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!areDimensionsCompatible(fingerprint.width, fingerprint.height, e.width, e.height)) {
      continue;
    }
    const dist = hammingDistanceHex64(fingerprint.dHash, e.dHash);
    if (dist <= MAX_HAMMING_DISTANCE && dist < bestDist) {
      bestIdx = i;
      bestDist = dist;
    }
  }
  if (bestIdx < 0) return null;
  const hit = entries[bestIdx];
  const updated: BrowserOcrCacheEntry = { ...hit, lastHitAt: Date.now() };
  writeBrowserOcrCache([updated, ...entries.filter((_, i) => i !== bestIdx)]);
  return {
    text: updated.text,
    matchType: bestDist === 0 ? "exact" : "perceptual",
  };
}

export function saveCachedBrowserOcr(
  fingerprint: BrowserImageFingerprint,
  text: string
): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const now = Date.now();
  const entries = readBrowserOcrCache().filter(
    (e) =>
      !(
        e.dHash === fingerprint.dHash &&
        areDimensionsCompatible(fingerprint.width, fingerprint.height, e.width, e.height)
      )
  );
  const next: BrowserOcrCacheEntry = {
    dHash: fingerprint.dHash,
    width: fingerprint.width,
    height: fingerprint.height,
    text: trimmed,
    createdAt: now,
    lastHitAt: now,
  };
  writeBrowserOcrCache([next, ...entries].slice(0, BROWSER_OCR_CACHE_MAX_ENTRIES));
}
