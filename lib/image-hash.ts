"use client";

/**
 * Browser-side image fingerprint & original-pixel blank-guard utilities.
 *
 * Parity guarantee: `detectBlankFromPixels`, `computeDHashFromPixels`, `hammingDistanceHex64`,
 * and `areDimensionsCompatible` mirror `electron/image-hash.ts` identically (verified by unit
 * parity tests in `tests/duplicate-detection.test.mjs`).
 *
 * Per Stage 3 & Stage 5 decisions:
 * - Perceptual image matching is disabled (`PERCEPTUAL_MATCHING_ENABLED = false`).
 * - Persistent browser/upload OCR localStorage cache is intentionally NOT used; the browser/upload
 *   path relies on the original-pixel blank guard here and exact SHA-256 server in-RAM caching.
 */

export const DHASH_GRID_WIDTH = 9;
export const DHASH_GRID_HEIGHT = 8;
export const DEFAULT_MAX_ASPECT_RATIO_DIFF = 0.12;
export const DEFAULT_MAX_DIMENSION_DIFF_RATIO = 0.15;
export const DEFAULT_BLANK_VARIANCE_THRESHOLD = 4.0;
export const PERCEPTUAL_MATCHING_ENABLED = false;

export const BLANK_EDGE_STEP_THRESHOLD = 12;
export const BLANK_DEV_THRESHOLD = 12;
export const BLANK_MIN_INTERIOR_EDGE_COUNT = 12;
export const BLANK_MIN_INTERIOR_GRADIENT = 12;
export const BLANK_BORDER_MARGIN_PX = 2;

const MAX_BLANK_SCAN_EDGE_PX = 1600;

export type RawPixelFormat = "bgra" | "rgba";

export interface ImageHashMetrics {
  dHash: string;
  luminanceVariance: number;
  isLikelyBlank: boolean;
}

export interface BlankGuardMetrics {
  medianLuminance: number;
  interiorDevFraction: number;
  interiorEdgeFraction: number;
  interiorEdgeCount: number;
  maxInteriorGradient: number;
  isLikelyBlank: boolean;
}

export interface BrowserImageFingerprint {
  width: number;
  height: number;
  medianLuminance: number;
  interiorEdgeCount: number;
  maxInteriorGradient: number;
  isLikelyBlank: boolean;
}

function readLuma(
  pixels: Uint8Array | Uint8ClampedArray,
  offset: number,
  pixelFormat: RawPixelFormat
): number {
  const r = pixelFormat === "bgra" ? pixels[offset + 2] : pixels[offset];
  const g = pixels[offset + 1];
  const b = pixelFormat === "bgra" ? pixels[offset] : pixels[offset + 2];
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

export function detectBlankFromPixels(
  pixels: Uint8Array | Uint8ClampedArray,
  pixelFormat: RawPixelFormat,
  width: number,
  height: number,
  options?: {
    edgeStepThreshold?: number;
    devThreshold?: number;
    minInteriorEdgeCount?: number;
    minInteriorGradient?: number;
    borderMarginPx?: number;
  }
): BlankGuardMetrics {
  const safeWidth = Math.floor(width);
  const safeHeight = Math.floor(height);
  if (safeWidth < 4 || safeHeight < 4 || pixels.length < safeWidth * safeHeight * 4) {
    return {
      medianLuminance: 0,
      interiorDevFraction: 0,
      interiorEdgeFraction: 0,
      interiorEdgeCount: 0,
      maxInteriorGradient: 0,
      isLikelyBlank: false,
    };
  }

  const edgeStepThreshold = options?.edgeStepThreshold ?? BLANK_EDGE_STEP_THRESHOLD;
  const devThreshold = options?.devThreshold ?? BLANK_DEV_THRESHOLD;
  const minInteriorEdgeCount = options?.minInteriorEdgeCount ?? BLANK_MIN_INTERIOR_EDGE_COUNT;
  const minInteriorGradient = options?.minInteriorGradient ?? BLANK_MIN_INTERIOR_GRADIENT;
  const borderMargin =
    options?.borderMarginPx ?? (safeWidth > 8 && safeHeight > 8 ? BLANK_BORDER_MARGIN_PX : 0);

  const total = safeWidth * safeHeight;
  const luma = new Uint8Array(total);
  const hist = new Uint32Array(256);

  for (let i = 0; i < total; i++) {
    const y = Math.max(0, Math.min(255, Math.round(readLuma(pixels, i * 4, pixelFormat))));
    luma[i] = y;
    hist[y] += 1;
  }

  const half = total >>> 1;
  let acc = 0;
  let medianLuminance = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc > half) {
      medianLuminance = v;
      break;
    }
  }

  const x0 = Math.min(borderMargin, Math.floor((safeWidth - 1) / 2));
  const y0 = Math.min(borderMargin, Math.floor((safeHeight - 1) / 2));
  const x1 = safeWidth - x0;
  const y1 = safeHeight - y0;
  const interiorCount = Math.max(1, (x1 - x0) * (y1 - y0));

  let interiorDevCount = 0;
  let interiorEdgeCount = 0;
  let maxInteriorGradient = 0;

  for (let y = y0; y < y1; y++) {
    const rowOffset = y * safeWidth;
    for (let x = x0; x < x1; x++) {
      const idx = rowOffset + x;
      const v = luma[idx];
      if (Math.abs(v - medianLuminance) >= devThreshold) {
        interiorDevCount += 1;
      }

      let grad = 0;
      if (x + 1 < x1) {
        const gx = Math.abs(v - luma[idx + 1]);
        if (gx > grad) grad = gx;
      }
      if (y + 1 < y1) {
        const gy = Math.abs(v - luma[idx + safeWidth]);
        if (gy > grad) grad = gy;
      }
      if (grad > maxInteriorGradient) {
        maxInteriorGradient = grad;
      }
      if (grad >= edgeStepThreshold) {
        interiorEdgeCount += 1;
      }
    }
  }

  const isLikelyBlank =
    interiorEdgeCount < minInteriorEdgeCount || maxInteriorGradient < minInteriorGradient;

  return {
    medianLuminance,
    interiorDevFraction: interiorDevCount / interiorCount,
    interiorEdgeFraction: interiorEdgeCount / interiorCount,
    interiorEdgeCount,
    maxInteriorGradient,
    isLikelyBlank,
  };
}

export function computeDHashFromPixels(
  pixels: Uint8Array | Uint8ClampedArray,
  pixelFormat: RawPixelFormat,
  width = DHASH_GRID_WIDTH,
  height = DHASH_GRID_HEIGHT,
  blankVarianceThreshold = DEFAULT_BLANK_VARIANCE_THRESHOLD
): ImageHashMetrics {
  const expectedPixels = width * height;
  if (width !== DHASH_GRID_WIDTH || height !== DHASH_GRID_HEIGHT) {
    throw new Error(`dHash requires a ${DHASH_GRID_WIDTH}x${DHASH_GRID_HEIGHT} pixel grid`);
  }
  if (pixels.length < expectedPixels * 4) {
    throw new Error(
      `Pixel buffer too small: expected at least ${expectedPixels * 4} bytes, got ${pixels.length}`
    );
  }

  const luma = new Float64Array(expectedPixels);
  let sum = 0;
  for (let i = 0; i < expectedPixels; i++) {
    const y = readLuma(pixels, i * 4, pixelFormat);
    luma[i] = y;
    sum += y;
  }
  const mean = sum / expectedPixels;
  let sqDiff = 0;
  for (let i = 0; i < expectedPixels; i++) {
    const d = luma[i] - mean;
    sqDiff += d * d;
  }
  const luminanceVariance = sqDiff / expectedPixels;

  let hash = BigInt(0);
  let bit = BigInt(0);
  for (let row = 0; row < height; row++) {
    const rowOff = row * width;
    for (let col = 0; col < width - 1; col++) {
      if (luma[rowOff + col] > luma[rowOff + col + 1]) {
        hash |= BigInt(1) << bit;
      }
      bit += BigInt(1);
    }
  }

  return {
    dHash: hash.toString(16).padStart(16, "0"),
    luminanceVariance,
    isLikelyBlank: luminanceVariance < blankVarianceThreshold,
  };
}

export function hammingDistanceHex64(hashA: string, hashB: string): number {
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

export function areDimensionsCompatible(
  w1: number,
  h1: number,
  w2: number,
  h2: number,
  maxAspectRatioDiff = DEFAULT_MAX_ASPECT_RATIO_DIFF,
  maxDimensionDiffRatio = DEFAULT_MAX_DIMENSION_DIFF_RATIO
): boolean {
  if (w1 <= 0 || h1 <= 0 || w2 <= 0 || h2 <= 0) return false;
  const r1 = w1 / h1;
  const r2 = w2 / h2;
  if (Math.abs(r1 - r2) / Math.max(r1, r2) > maxAspectRatioDiff) return false;
  return (
    Math.abs(w1 - w2) / Math.max(w1, w2) <= maxDimensionDiffRatio &&
    Math.abs(h1 - h2) / Math.max(h1, h2) <= maxDimensionDiffRatio
  );
}

function computeScanSize(width: number, height: number): { scanW: number; scanH: number } {
  const longest = Math.max(width, height);
  if (longest <= MAX_BLANK_SCAN_EDGE_PX) {
    return { scanW: width, scanH: height };
  }
  const scale = MAX_BLANK_SCAN_EDGE_PX / longest;
  return {
    scanW: Math.max(1, Math.round(width * scale)),
    scanH: Math.max(1, Math.round(height * scale)),
  };
}

export function computeCanvasFingerprint(
  sourceCanvas: HTMLCanvasElement
): BrowserImageFingerprint | null {
  if (typeof document === "undefined") return null;
  if (sourceCanvas.width <= 0 || sourceCanvas.height <= 0) return null;

  const { scanW, scanH } = computeScanSize(sourceCanvas.width, sourceCanvas.height);
  const work = document.createElement("canvas");
  work.width = scanW;
  work.height = scanH;
  const ctx = work.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(sourceCanvas, 0, 0, scanW, scanH);
  const data = ctx.getImageData(0, 0, scanW, scanH).data;
  const blank = detectBlankFromPixels(data, "rgba", scanW, scanH);
  work.width = 0;
  work.height = 0;

  return {
    width: sourceCanvas.width,
    height: sourceCanvas.height,
    medianLuminance: blank.medianLuminance,
    interiorEdgeCount: blank.interiorEdgeCount,
    maxInteriorGradient: blank.maxInteriorGradient,
    isLikelyBlank: blank.isLikelyBlank,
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

    const { scanW, scanH } = computeScanSize(width, height);
    const work = document.createElement("canvas");
    work.width = scanW;
    work.height = scanH;
    const ctx = work.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, scanW, scanH);
    const data = ctx.getImageData(0, 0, scanW, scanH).data;
    const blank = detectBlankFromPixels(data, "rgba", scanW, scanH);
    work.width = 0;
    work.height = 0;

    return {
      width,
      height,
      medianLuminance: blank.medianLuminance,
      interiorEdgeCount: blank.interiorEdgeCount,
      maxInteriorGradient: blank.maxInteriorGradient,
      isLikelyBlank: blank.isLikelyBlank,
    };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
